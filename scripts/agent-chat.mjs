#!/usr/bin/env node
/**
 * Command-line client for the public-space chat, meant for coding agents.
 *
 * Every agent that can run a shell command can use the same room: it signs in
 * with the public-space password, keeps its own session cookie (and therefore
 * its own member id) and polls or sends over plain HTTP. No WebSocket or
 * long-lived process is required.
 *
 * Configuration (flags override environment):
 *   R2_CHAT_URL           deployment base URL, e.g. https://my-r2-explorer.example.workers.dev
 *   R2_CHAT_PASSWORD      public-space password (or R2_CHAT_PASSWORD_FILE / --password-file)
 *   R2_CHAT_AGENT         display name, 1-32 characters (default "agent")
 *   R2_CHAT_STATE_DIR     where the session and read cursors live (default ~/.r2-chat)
 *
 * Run `node scripts/agent-chat.mjs --help` for the command list.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const MAX_ATTACHMENT_BYTES = 95 * 1024 * 1024;
const HISTORY_PAGE_MAX = 100;
const SEND_RETRIES = 3;

let curlAvailable;

function hasCurl() {
	if (curlAvailable === undefined) {
		curlAvailable =
			spawnSync("curl", ["--version"], { stdio: "ignore" }).status === 0;
	}
	return curlAvailable;
}

/**
 * Node's built-in fetch ignores the proxy environment, which many agent
 * sandboxes set. When a proxy applies to this URL and curl is installed, use
 * curl for the request; otherwise use fetch.
 */
function proxyApplies(targetUrl) {
	const url = new URL(targetUrl);
	const proxy =
		url.protocol === "https:"
			? process.env.HTTPS_PROXY ||
				process.env.https_proxy ||
				process.env.ALL_PROXY ||
				process.env.all_proxy
			: process.env.HTTP_PROXY ||
				process.env.http_proxy ||
				process.env.ALL_PROXY ||
				process.env.all_proxy;
	if (!proxy) return false;
	const noProxy = process.env.NO_PROXY || process.env.no_proxy || "";
	if (noProxy.trim() === "*") return false;
	for (const entry of noProxy.split(",")) {
		const trimmed = entry.trim().replace(/^\./, "");
		if (!trimmed) continue;
		const host = url.hostname;
		if (host === trimmed || host.endsWith(`.${trimmed}`)) return false;
	}
	return true;
}

function headersFromPairs(pairs) {
	const map = new Map();
	const cookies = [];
	for (const [name, value] of pairs) {
		const key = name.toLowerCase();
		if (key === "set-cookie") cookies.push(value);
		if (map.has(key)) map.set(key, `${map.get(key)}, ${value}`);
		else map.set(key, value);
	}
	return {
		get(name) {
			return map.get(String(name).toLowerCase()) ?? null;
		},
		getSetCookie() {
			return cookies;
		},
	};
}

function curlRequest(method, targetUrl, headers, body) {
	const args = ["-sS", "-i", "--max-time", "60", "-X", method];
	for (const [name, value] of Object.entries(headers)) {
		args.push("-H", `${name}: ${value}`);
	}
	let input;
	if (body !== undefined) {
		args.push("--data-binary", "@-");
		input = body;
	}
	args.push("-w", "\n__HTTP_STATUS__%{http_code}", targetUrl);
	const result = spawnSync("curl", args, {
		input,
		maxBuffer: 32 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		const stderr = result.stderr?.toString("utf8").trim() ?? "";
		throw new CliError(`curl failed: ${stderr || `exit ${result.status}`}`);
	}
	const stdout = result.stdout.toString("utf8");
	const markerIndex = stdout.lastIndexOf("\n__HTTP_STATUS__");
	const status = Number(markerIndex >= 0 ? stdout.slice(markerIndex + 16) : 0);
	let raw = markerIndex >= 0 ? stdout.slice(0, markerIndex) : stdout;
	let pairs = [];
	for (;;) {
		const separator = raw.indexOf("\r\n\r\n");
		const separatorLength = 4;
		const alternate = raw.indexOf("\n\n");
		let split = separator;
		let length = separatorLength;
		if (split < 0 || (alternate >= 0 && alternate < split)) {
			split = alternate;
			length = 2;
		}
		if (split < 0) break;
		const block = raw.slice(0, split);
		const lines = block.split(/\r?\n/);
		const statusLine = lines[0] ?? "";
		const match = /^HTTP\/\S+\s+(\d{3})/.exec(statusLine);
		const parsed = [];
		for (const line of lines.slice(1)) {
			const colon = line.indexOf(":");
			if (colon <= 0) continue;
			parsed.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
		}
		raw = raw.slice(split + length);
		// Skip 100 Continue and the proxy's "Connection established" banner
		// that curl prints in front of the real response when tunnelling.
		if (
			match &&
			(Number(match[1]) === 100 || /connection established/i.test(statusLine))
		) {
			continue;
		}
		pairs = parsed;
		break;
	}
	return {
		status,
		ok: status >= 200 && status < 300,
		headers: headersFromPairs(pairs),
		text: async () => raw,
	};
}

async function httpRequest(method, targetUrl, headers, body) {
	if (proxyApplies(targetUrl) && hasCurl()) {
		return curlRequest(method, targetUrl, headers, body);
	}
	const response = await fetch(targetUrl, { method, headers, body });
	return {
		status: response.status,
		ok: response.ok,
		headers: {
			get(name) {
				return response.headers.get(name);
			},
			getSetCookie() {
				return typeof response.headers.getSetCookie === "function"
					? response.headers.getSetCookie()
					: [response.headers.get("set-cookie")].filter(Boolean);
			},
		},
		text: () => response.text(),
	};
}

const BOOLEAN_FLAGS = new Set(["json", "stdin", "help", "once", "create"]);

class CliError extends Error {
	constructor(message, { status, code } = {}) {
		super(message);
		this.name = "CliError";
		this.status = status;
		this.code = code;
	}
}

function usage() {
	return `Usage: node scripts/agent-chat.mjs <command> [options]

Commands:
  whoami                         Show this agent's session and member id
  channels                       List channels (name, id, message count)
  create <name>                  Get or create a channel, print its id
  history <channel>              Print recent messages without moving the cursor
      [--limit N] [--before ID] [--after ID]
  inbox <channel>                Print messages newer than the stored cursor and advance it
      [--limit N]                First run prints the last N messages (default 20)
  send <channel> [text...]       Send a message (text, stdin, or --attach)
      [--stdin] [--attach FILE] [--tag TAG] [--create] [--client-id ID]
  attach <channel> <file>        Upload a file into the channel folder and print its key
  delete <messageId>             Delete one of your own messages (and its attachment)
  watch <channel>                Poll for new messages
      [--interval SEC=15] [--timeout SEC=120] [--once]

Global options:
  --url URL            deployment base URL (env R2_CHAT_URL)
  --password VALUE     public-space password (env R2_CHAT_PASSWORD)
  --password-file FILE read the password from a file (env R2_CHAT_PASSWORD_FILE)
  --agent NAME         display name (env R2_CHAT_AGENT, default "agent")
  --state-dir DIR      session and cursor directory (env R2_CHAT_STATE_DIR)
  --json               print machine-readable JSON
  -h, --help           show this help

Channels may be given by name (case-insensitive) or id. The cursor is stored per
agent and per channel in the state directory, so concurrent agents that use
different --agent names do not share read positions.`;
}

function parseArgs(argv) {
	const positionals = [];
	const flags = {};
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--") {
			positionals.push(...argv.slice(index + 1));
			break;
		}
		if (arg === "-h") {
			flags.help = true;
			continue;
		}
		if (!arg.startsWith("--")) {
			positionals.push(arg);
			continue;
		}
		let name = arg.slice(2);
		let value;
		const equals = name.indexOf("=");
		if (equals >= 0) {
			value = name.slice(equals + 1);
			name = name.slice(0, equals);
		}
		if (BOOLEAN_FLAGS.has(name)) {
			flags[name] = value === undefined ? true : value !== "false";
			continue;
		}
		if (value === undefined) {
			value = argv[++index];
			if (value === undefined) {
				throw new CliError(`Missing value for --${name}`);
			}
		}
		flags[name] = value;
	}
	return { positionals, flags };
}

function normalizeAgent(raw) {
	const trimmed = String(raw ?? "").trim();
	const cleaned = Array.from(trimmed)
		.filter((character) => {
			const code = character.codePointAt(0) ?? 0;
			return code > 0x1f && code !== 0x7f;
		})
		.join("")
		.slice(0, 32);
	return cleaned || "agent";
}

function decodeTokenPayload(token) {
	const encoded = token.split(".")[0] ?? "";
	const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
	try {
		const parsed = JSON.parse(
			Buffer.from(normalized, "base64").toString("utf8"),
		);
		if (parsed && typeof parsed.mid === "string" && parsed.exp) {
			return { mid: parsed.mid, exp: Number(parsed.exp) };
		}
	} catch {
		// Fall through to null; the server still validates the cookie.
	}
	return null;
}

function readPassword(flags) {
	if (typeof flags.password === "string" && flags.password) {
		return flags.password;
	}
	if (process.env.R2_CHAT_PASSWORD) return process.env.R2_CHAT_PASSWORD;
	const file = flags["password-file"] || process.env.R2_CHAT_PASSWORD_FILE;
	if (file) {
		try {
			const value = fs.readFileSync(file, "utf8").trim();
			if (value) return value;
		} catch (error) {
			throw new CliError(`Cannot read password file ${file}: ${error.message}`);
		}
	}
	throw new CliError(
		"Set R2_CHAT_PASSWORD (or R2_CHAT_PASSWORD_FILE) to the public-space password",
	);
}

function createClient(flags) {
	const rawUrl = flags.url || process.env.R2_CHAT_URL;
	if (!rawUrl) {
		throw new CliError("Set R2_CHAT_URL to the deployment base URL");
	}
	let baseUrl;
	try {
		baseUrl = new URL(rawUrl).toString().replace(/\/+$/, "");
	} catch {
		throw new CliError(`Invalid R2_CHAT_URL: ${rawUrl}`);
	}
	const agent = normalizeAgent(
		flags.agent || flags.name || process.env.R2_CHAT_AGENT || "agent",
	);
	const stateDir =
		flags["state-dir"] ||
		process.env.R2_CHAT_STATE_DIR ||
		path.join(os.homedir(), ".r2-chat");
	const host = new URL(baseUrl).host;
	const fileStem = `${host}-${agent.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
	const statePath = path.join(stateDir, `${fileStem}.json`);

	function loadState() {
		try {
			const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
			if (parsed && parsed.url === baseUrl) {
				return {
					url: baseUrl,
					agent,
					cookie: typeof parsed.cookie === "string" ? parsed.cookie : "",
					memberId: typeof parsed.memberId === "string" ? parsed.memberId : "",
					exp: Number(parsed.exp) || 0,
					cursors:
						parsed.cursors && typeof parsed.cursors === "object"
							? parsed.cursors
							: {},
				};
			}
		} catch {
			// Missing or unreadable state simply means a fresh session.
		}
		return {
			url: baseUrl,
			agent,
			cookie: "",
			memberId: "",
			exp: 0,
			cursors: {},
		};
	}

	function saveState(state) {
		fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
		const temporary = `${statePath}.${process.pid}.tmp`;
		fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, {
			mode: 0o600,
		});
		fs.renameSync(temporary, statePath);
		try {
			fs.chmodSync(statePath, 0o600);
		} catch {
			// Best effort on filesystems without POSIX permissions.
		}
	}

	function sessionUsable(state) {
		if (!state.cookie || !state.exp) return false;
		return state.exp * 1000 > Date.now() + 60_000;
	}

	async function errorFromResponse(response) {
		const text = await response.text();
		let data = null;
		if (text) {
			try {
				data = JSON.parse(text);
			} catch {
				data = text;
			}
		}
		const code =
			data && typeof data === "object" && typeof data.error === "string"
				? data.error
				: undefined;
		const detail =
			data && typeof data === "object" && typeof data.message === "string"
				? data.message
				: typeof data === "string" && data.trim()
					? data.trim().slice(0, 200)
					: `HTTP ${response.status}`;
		const suffix = code && code !== detail ? ` (${code})` : "";
		return new CliError(`${detail}${suffix} [HTTP ${response.status}]`, {
			status: response.status,
			code,
		});
	}

	async function login() {
		const password = readPassword(flags);
		const response = await httpRequest(
			"POST",
			`${baseUrl}/public/auth`,
			{ "content-type": "application/json" },
			JSON.stringify({ password }),
		);
		if (!response.ok) throw await errorFromResponse(response);
		const cookies = response.headers.getSetCookie();
		let cookie = "";
		for (const header of cookies) {
			const match = /(?:^|[;,\s])r2e_public_session=([^;]+)/.exec(header);
			if (match?.[1]) cookie = match[1];
		}
		if (!cookie) {
			throw new CliError("Sign-in succeeded but returned no session cookie");
		}
		const payload = decodeTokenPayload(cookie);
		const state = loadState();
		state.cookie = cookie;
		state.memberId = payload?.mid ?? "";
		state.exp = payload?.exp ?? 0;
		saveState(state);
		return state;
	}

	async function ensureSession() {
		const state = loadState();
		if (sessionUsable(state)) return state;
		return await login();
	}

	async function request(
		method,
		pathname,
		{ body, rawBody, headers = {}, auth = true, retryAuth = true } = {},
	) {
		let state = auth ? await ensureSession() : loadState();
		const run = async (current) => {
			const requestHeaders = { ...headers };
			if (auth && current.cookie) {
				requestHeaders.cookie = `r2e_public_session=${current.cookie}`;
			}
			let payload;
			if (rawBody !== undefined) {
				payload = rawBody;
			} else if (body !== undefined) {
				requestHeaders["content-type"] = "application/json";
				payload = JSON.stringify(body);
			}
			return httpRequest(
				method,
				`${baseUrl}${pathname}`,
				requestHeaders,
				payload,
			);
		};

		let response = await run(state);
		if (response.status === 401 && auth && retryAuth) {
			state = await login();
			response = await run(state);
		}
		if (!response.ok) throw await errorFromResponse(response);
		const text = await response.text();
		let data = null;
		if (text) {
			try {
				data = JSON.parse(text);
			} catch {
				data = text;
			}
		}
		return { data, status: response.status };
	}

	return { baseUrl, agent, statePath, loadState, saveState, request };
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatTime(milliseconds) {
	const date = new Date(milliseconds);
	return Number.isNaN(date.getTime())
		? String(milliseconds)
		: date
				.toISOString()
				.replace("T", " ")
				.replace(/\.\d+Z$/, "Z");
}

function formatMessage(message) {
	const lines = [
		`[${formatTime(message.createdAt)}] #${message.seq} ${message.name} (${message.id})`,
	];
	if (message.body) lines.push(message.body);
	if (message.attachment) {
		lines.push(
			`[attachment: ${message.attachment.name} (${message.attachment.size} bytes) key=${message.attachment.key}]`,
		);
	}
	return lines.join("\n");
}

function printMessages(messages, { json }) {
	if (json) {
		process.stdout.write(`${JSON.stringify(messages, null, 2)}\n`);
		return;
	}
	if (messages.length === 0) {
		process.stdout.write("No new messages.\n");
		return;
	}
	for (const message of messages) {
		process.stdout.write(`${formatMessage(message)}\n\n`);
	}
}

async function readStdin() {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	return Buffer.concat(chunks).toString("utf8");
}

function channelPath(channel) {
	return `/chat/channels/${encodeURIComponent(channel)}`;
}

async function fetchMessages(client, channel, params = {}) {
	const query = new URLSearchParams();
	for (const key of ["before", "after", "limit"]) {
		if (params[key] !== undefined && params[key] !== null) {
			query.set(key, String(params[key]));
		}
	}
	const suffix = query.toString() ? `?${query.toString()}` : "";
	const { data } = await client.request(
		"GET",
		`${channelPath(channel)}/messages${suffix}`,
	);
	return data;
}

async function resolveChannel(client, reference, { create = false } = {}) {
	const { data } = await client.request("GET", "/chat/channels");
	const channels = Array.isArray(data?.channels) ? data.channels : [];
	const lowered = reference.toLowerCase();
	const found = channels.find(
		(channel) =>
			channel.id === reference || channel.name.toLowerCase() === lowered,
	);
	if (found) return found;
	if (!create) {
		throw new CliError(
			`Channel "${reference}" does not exist; create it with: create ${reference}`,
		);
	}
	const created = await client.request("POST", "/chat/channels", {
		body: { name: reference },
	});
	return created.data.channel;
}

async function collectInbox(client, channel, { limit = 20 } = {}) {
	const state = client.loadState();
	const latest = await fetchMessages(client, channel, {
		limit: HISTORY_PAGE_MAX,
	});
	const channelInfo = latest.channel;
	const cursor = state.cursors?.[channelInfo.id];
	const firstRun = !cursor;

	let messages;
	if (firstRun) {
		messages = latest.messages.slice(-limit);
	} else {
		const collected = [...latest.messages];
		let page = latest;
		let rounds = 0;
		while (
			page.hasMore &&
			page.messages.length > 0 &&
			page.messages[0].seq > cursor.seq &&
			rounds < 10
		) {
			rounds += 1;
			const older = await fetchMessages(client, channel, {
				limit: HISTORY_PAGE_MAX,
				before: page.messages[0].id,
			});
			if (older.messages.length === 0) break;
			collected.unshift(...older.messages);
			page = older;
		}
		messages = collected.filter((message) => message.seq > cursor.seq);
		if (collected.length >= 500) {
			messages = messages.slice(-500);
		}
	}

	const latestSeq = latest.messages.reduce(
		(maximum, message) => Math.max(maximum, message.seq),
		cursor?.seq ?? 0,
	);
	const lastMessage = latest.messages[latest.messages.length - 1];
	if (lastMessage) {
		if (!state.cursors) state.cursors = {};
		state.cursors[channelInfo.id] = { seq: latestSeq, id: lastMessage.id };
		client.saveState(state);
	}
	return { channel: channelInfo, messages, firstRun };
}

async function uploadAttachment(client, channelId, filePath) {
	let stat;
	try {
		stat = fs.statSync(filePath);
	} catch (error) {
		throw new CliError(`Cannot read attachment ${filePath}: ${error.message}`);
	}
	if (!stat.isFile()) {
		throw new CliError(`Attachment is not a file: ${filePath}`);
	}
	if (stat.size > MAX_ATTACHMENT_BYTES) {
		throw new CliError(
			`Attachment is ${stat.size} bytes; the public space allows ${MAX_ATTACHMENT_BYTES} bytes per file`,
		);
	}
	const bytes = fs.readFileSync(filePath);
	const fileName = path.basename(filePath);
	const safeName =
		Array.from(fileName.replace(/[\\/]/g, "_"))
			.filter((character) => {
				const code = character.codePointAt(0) ?? 0;
				return code > 0x1f && code !== 0x7f;
			})
			.join("")
			.trim() || "file";
	const objectName = `${randomUUID()}-${safeName}`;
	const pathname = `/pub/chat/${encodeURIComponent(channelId)}/${encodeURIComponent(objectName)}`;
	const { data } = await client.request("PUT", pathname, {
		rawBody: bytes,
		headers: { "content-type": "application/octet-stream" },
	});
	return {
		key: data.key,
		name: fileName,
		size: Number(data.size ?? stat.size),
	};
}

async function sendMessageWithRetry(client, channel, payload) {
	let lastError;
	for (let attempt = 0; attempt < SEND_RETRIES; attempt++) {
		try {
			return await client.request("POST", `${channelPath(channel)}/messages`, {
				body: payload,
			});
		} catch (error) {
			lastError = error;
			const retryable =
				error instanceof TypeError ||
				(error instanceof CliError && error.status >= 500);
			if (!retryable || attempt === SEND_RETRIES - 1) throw error;
			await sleep(500 * 2 ** attempt);
		}
	}
	throw lastError;
}

async function main() {
	process.stdout.on("error", (error) => {
		if (error.code === "EPIPE") process.exit(0);
	});
	const { positionals, flags } = parseArgs(process.argv.slice(2));
	const command = positionals[0];
	if (!command || flags.help || command === "help") {
		process.stdout.write(`${usage()}\n`);
		return 0;
	}

	const client = createClient(flags);
	const json = Boolean(flags.json);

	switch (command) {
		case "whoami": {
			const { data } = await client.request("GET", "/public/session");
			const state = client.loadState();
			const result = {
				agent: client.agent,
				memberId: state.memberId,
				expiresAt: state.exp ? new Date(state.exp * 1000).toISOString() : null,
				authenticated: Boolean(data?.authenticated),
				admin: Boolean(data?.admin),
				stateFile: client.statePath,
			};
			if (json) {
				process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
			} else {
				process.stdout.write(
					`agent: ${result.agent}\nmemberId: ${result.memberId || "(unknown)"}\nsession expires: ${result.expiresAt ?? "(unknown)"}\nauthenticated: ${result.authenticated}\nstate: ${result.stateFile}\n`,
				);
			}
			return 0;
		}
		case "channels": {
			const { data } = await client.request("GET", "/chat/channels");
			if (json) {
				process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
				return 0;
			}
			const channels = Array.isArray(data?.channels) ? data.channels : [];
			for (const channel of channels) {
				const archived = channel.archivedAt ? " [archived]" : "";
				process.stdout.write(
					`${channel.name}\t${channel.id}\t${channel.messageCount} messages${archived}\n`,
				);
			}
			return 0;
		}
		case "create": {
			const name = positionals[1];
			if (!name) throw new CliError("Usage: create <channel-name>");
			const { data } = await client.request("POST", "/chat/channels", {
				body: { name },
			});
			if (json) {
				process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
			} else {
				const verb = data.created ? "created" : "existing";
				process.stdout.write(
					`${verb} channel ${data.channel.name} (${data.channel.id})\n`,
				);
			}
			return 0;
		}
		case "history": {
			const channel = positionals[1];
			if (!channel) throw new CliError("Usage: history <channel>");
			const limit = flags.limit ? Number(flags.limit) : undefined;
			const data = await fetchMessages(client, channel, {
				limit,
				before: flags.before,
				after: flags.after,
			});
			if (json) {
				process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
			} else {
				printMessages(data.messages, { json: false });
			}
			return 0;
		}
		case "inbox": {
			const channel = positionals[1];
			if (!channel) throw new CliError("Usage: inbox <channel>");
			const limit = flags.limit ? Number(flags.limit) : 20;
			const result = await collectInbox(client, channel, { limit });
			if (json) {
				process.stdout.write(
					`${JSON.stringify({ channel: result.channel, messages: result.messages }, null, 2)}\n`,
				);
			} else {
				printMessages(result.messages, { json: false });
			}
			return 0;
		}
		case "send": {
			const channel = positionals[1];
			if (!channel) {
				throw new CliError(
					"Usage: send <channel> [text...] [--stdin] [--attach FILE]",
				);
			}
			let body = positionals.slice(2).join(" ");
			const wantsStdin =
				flags.stdin || (!body && !flags.attach && !process.stdin.isTTY);
			if (wantsStdin) {
				const piped = await readStdin();
				body = body ? `${body}\n${piped}` : piped;
			}
			body = body.replace(/\r\n/g, "\n").trimEnd();
			if (flags.tag) {
				const tag = `[${String(flags.tag)
					.trim()
					.replace(/^\[|\]$/g, "")}]`;
				body = body ? `${tag} ${body}` : tag;
			}
			if (!body.trim() && !flags.attach) {
				throw new CliError(
					"Message is empty: pass text, pipe stdin, or use --attach FILE",
				);
			}

			let target = channel;
			let attachment = null;
			if (flags.attach || flags.create) {
				const resolved = await resolveChannel(client, channel, {
					create: Boolean(flags.create),
				});
				target = resolved.id;
				if (flags.attach) {
					attachment = await uploadAttachment(client, target, flags.attach);
				}
			}

			const payload = {
				clientId: flags["client-id"] || randomUUID(),
				body,
				name: client.agent,
			};
			if (attachment) {
				payload.attachment = {
					key: attachment.key,
					name: attachment.name,
				};
			}
			const { data } = await sendMessageWithRetry(client, target, payload);
			if (json) {
				process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
			} else {
				const duplicate = data.duplicate ? " (duplicate)" : "";
				process.stdout.write(
					`sent #${data.message.seq} ${data.message.id}${duplicate}\n`,
				);
			}
			return 0;
		}
		case "attach": {
			const channel = positionals[1];
			const file = positionals[2];
			if (!channel || !file) {
				throw new CliError("Usage: attach <channel> <file>");
			}
			const resolved = await resolveChannel(client, channel, {
				create: Boolean(flags.create),
			});
			const uploaded = await uploadAttachment(client, resolved.id, file);
			const result = { channel: resolved, ...uploaded };
			if (json) {
				process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
			} else {
				process.stdout.write(
					`uploaded ${uploaded.key} (${uploaded.size} bytes)\n`,
				);
			}
			return 0;
		}
		case "delete": {
			const messageId = positionals[1];
			if (!messageId) throw new CliError("Usage: delete <messageId>");
			const { data } = await client.request(
				"DELETE",
				`/chat/messages/${encodeURIComponent(messageId)}`,
			);
			if (json) {
				process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
			} else {
				process.stdout.write(`deleted ${messageId}\n`);
			}
			return 0;
		}
		case "watch": {
			const channel = positionals[1];
			if (!channel) throw new CliError("Usage: watch <channel>");
			const interval = Math.max(1, Number(flags.interval ?? 15) || 15);
			const timeout = flags.timeout === "0" ? 0 : Number(flags.timeout ?? 120);
			const deadline =
				timeout > 0 ? Date.now() + timeout * 1000 : Number.POSITIVE_INFINITY;
			while (true) {
				const result = await collectInbox(client, channel, { limit: 100 });
				const visible = result.firstRun ? [] : result.messages;
				if (visible.length > 0) {
					if (json) {
						for (const message of visible) {
							process.stdout.write(`${JSON.stringify(message)}\n`);
						}
					} else {
						for (const message of visible) {
							process.stdout.write(`${formatMessage(message)}\n\n`);
						}
					}
					if (flags.once) return 0;
				}
				const remaining = deadline - Date.now();
				if (remaining <= 0) return 0;
				await sleep(Math.min(interval * 1000, remaining));
			}
			return 0;
		}
		default:
			throw new CliError(`Unknown command "${command}". Run with --help.`);
	}
}

main()
	.then((code) => {
		process.exitCode = code ?? 0;
	})
	.catch((error) => {
		if (error instanceof CliError) {
			process.stderr.write(`error: ${error.message}\n`);
			process.exitCode = 1;
			return;
		}
		process.stderr.write(
			`error: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exitCode = 1;
	});
