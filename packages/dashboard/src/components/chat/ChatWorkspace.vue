<template>
  <div class="chat-workspace q-pa-md">
    <div v-if="!chatEnabled" class="text-grey q-pa-lg text-center">
      Chat is not enabled on this deployment.
    </div>
    <div v-else class="row q-col-gutter-md">
      <div class="col-12 col-md-3">
        <q-card flat bordered>
          <q-card-section>
            <div class="text-subtitle1">Channels</div>
            <div class="row q-gutter-xs q-mt-sm">
              <q-input
                v-model="newChannelName"
                dense
                outlined
                placeholder="New or existing channel"
                class="col"
                @keyup.enter="joinOrCreateChannel"
              />
              <q-btn
                color="primary"
                icon="add"
                aria-label="Create or join channel"
                :loading="creatingChannel"
                @click="joinOrCreateChannel"
              />
            </div>
            <div v-if="channelError" class="text-negative text-caption q-mt-xs">
              {{ channelError }}
            </div>
            <q-list dense class="q-mt-sm">
              <q-item
                v-for="channel in channels"
                :key="channel.id"
                clickable
                :active="channel.id === activeChannelId"
                active-class="bg-blue-1"
                @click="selectChannel(channel.id)"
              >
                <q-item-section>
                  <q-item-label>
                    {{ channel.name }}
                    <q-badge v-if="channel.archivedAt" color="grey" label="archived" />
                    <q-badge
                      v-if="channelUnread[channel.id]"
                      color="red"
                      class="channel-unread q-ml-xs"
                    >{{ channelUnread[channel.id] }}</q-badge>
                  </q-item-label>
                  <q-item-label caption>{{ channel.messageCount }} messages</q-item-label>
                </q-item-section>
              </q-item>
            </q-list>
          </q-card-section>
        </q-card>

        <q-card flat bordered class="q-mt-md">
          <q-card-section>
            <div class="text-subtitle1">You</div>
            <q-input
              v-model="displayName"
              dense
              outlined
              label="Display name"
              :readonly="isChatAdmin"
              :hint="isChatAdmin ? 'Administrator name is generated for this session' : ''"
              @keyup.enter="applyName"
              @blur="applyName"
            />
            <div class="text-caption text-grey q-mt-sm">
              {{ connectionLabel }}
              <span v-if="activeChannel"> · {{ onlineMembers.length }} online</span>
            </div>
            <div v-if="connectionError" class="text-caption text-negative q-mt-xs">
              {{ connectionError }}
            </div>
            <div v-if="onlineMembers.length" class="text-caption q-mt-xs">
              {{ onlineMembers.map((member) => member.name).join(", ") }}
            </div>
            <div class="chat-notify q-mt-sm">
              <div
                v-if="notificationState === 'unsupported'"
                class="text-caption text-grey"
              >
                Desktop notifications are not supported in this browser.
              </div>
              <div
                v-else-if="notificationState === 'denied'"
                class="text-caption text-grey"
              >
                Desktop notifications are blocked in your browser settings.
              </div>
              <q-toggle
                v-else-if="notificationState === 'granted'"
                :model-value="desktopNotifyOn"
                dense
                size="sm"
                label="Desktop notifications"
                @update:model-value="setDesktopNotify"
              />
              <q-btn
                v-else
                flat
                dense
                no-caps
                size="sm"
                color="primary"
                label="Enable desktop notifications"
                @click="enableDesktopNotifications"
              />
            </div>
          </q-card-section>
        </q-card>
      </div>

      <div class="col-12 col-md-9">
        <q-card flat bordered class="chat-panel">
          <q-card-section class="row items-center q-py-sm">
            <div class="text-subtitle1 col">
              {{ activeChannel ? activeChannel.name : "Select a channel" }}
            </div>
            <q-btn
              v-if="isAdmin && activeChannel"
              flat
              dense
              color="negative"
              label="Clear channel"
              @click="confirmClearChannel"
            />
            <q-btn
              v-if="isAdmin && activeChannel"
              flat
              dense
              :label="activeChannel.archivedAt ? 'Unarchive' : 'Archive'"
              @click="toggleArchive"
            />
          </q-card-section>
          <q-separator />
          <div
            ref="messageList"
            class="chat-messages q-pa-md"
            @scroll="onMessagesScroll"
          >
            <div v-if="loadingHistory" class="text-center q-pa-md">
              <q-spinner color="primary" />
            </div>
            <div v-if="hasMore && !loadingHistory" class="text-center q-mb-sm">
              <q-btn
                flat
                dense
                size="sm"
                label="Load older"
                :loading="loadingOlder"
                @click="loadOlder"
              />
            </div>
            <div
              v-if="!messages.length && !loadingHistory"
              class="text-grey text-center q-pa-lg"
            >
              No messages yet.
            </div>
            <div
              v-for="message in messages"
              :key="message.id"
              class="chat-message"
              :class="{ own: isOwn(message) }"
            >
              <div class="chat-meta">
                <span class="chat-author">{{ message.name }}</span>
                <q-badge v-if="message.fromAdmin" color="primary" label="admin" />
                <span class="chat-id" :title="formatTime(message.createdAt)">#{{ message.id }}</span>
                <q-btn
                  v-if="canDelete(message)"
                  flat
                  dense
                  round
                  size="xs"
                  icon="delete"
                  aria-label="Delete message"
                  @click="removeMessage(message)"
                />
              </div>
              <div v-if="message.body" class="chat-body">{{ message.body }}</div>
              <div v-if="message.attachment" class="chat-attachment">
                <q-btn
                  flat
                  dense
                  no-caps
                  color="primary"
                  icon="attach_file"
                  :label="message.attachment.name"
                  @click="downloadAttachment(message)"
                />
                <span
                  v-if="isExpired(message.attachment.key)"
                  class="text-caption text-negative"
                >
                  Attachment expired or deleted
                </span>
              </div>
            </div>

            <div
              v-for="pending in pendingList"
              :key="pending.clientId"
              class="chat-message own pending"
            >
              <div class="chat-meta">
                <span class="chat-author">{{ displayName }}</span>
                <span class="chat-time">sending…</span>
              </div>
              <div v-if="pending.body" class="chat-body">{{ pending.body }}</div>
              <div v-if="pending.attachment" class="chat-attachment">
                {{ pending.attachment.name }}
              </div>
              <div v-if="pending.status === 'failed'" class="text-negative text-caption">
                {{ pending.error }}
                <q-btn flat dense size="sm" label="Retry" @click="retryPending(pending)" />
                <q-btn flat dense size="sm" label="Remove" @click="dropPending(pending.clientId)" />
              </div>
            </div>

            <div v-if="typingLabel" class="text-caption text-grey">{{ typingLabel }}</div>

            <div v-if="unseenCount > 0" class="new-messages-wrap">
              <q-btn
                class="new-messages-btn"
                color="primary"
                dense
                no-caps
                rounded
                :label="unseenLabel"
                @click="jumpToLatest"
              />
            </div>
          </div>
          <q-separator />
          <q-card-section>
            <div v-if="uploading" class="text-caption q-mb-xs">
              Uploading {{ uploadingName }} — {{ uploadProgress }}%
            </div>
            <div v-if="sendError" class="text-negative text-caption q-mb-xs">
              {{ sendError }}
            </div>
            <q-input
              v-model="draft"
              type="textarea"
              outlined
              dense
              autogrow
              :disable="!activeChannel || !connected"
              placeholder="Write a message… (Enter to send, Shift+Enter for a new line)"
              @keydown="onKeydown"
              @update:model-value="onDraftInput"
            />
            <div class="row items-center q-mt-sm">
              <input
                ref="attachmentInput"
                type="file"
                style="display: none"
                @change="onAttachmentPicked"
              />
              <q-btn
                flat
                dense
                icon="attach_file"
                label="Attach"
                :disable="!activeChannel || uploading"
                @click="pickAttachment"
              />
              <q-space />
              <span class="text-caption text-grey q-mr-sm">{{ draftLength }} / 4000</span>
              <q-btn
                color="primary"
                label="Send"
                :loading="sending"
                :disable="!canSend"
                @click="send"
              />
            </div>
          </q-card-section>
        </q-card>
      </div>
    </div>
  </div>
</template>

<script>
import {
	archiveAdminChatChannel,
	browserNotificationState,
	chatAttachmentUrl,
	chatMessagePreview,
	checkChatAttachmentAvailable,
	clearAdminChatChannel,
	createChatChannel,
	deleteChatMessage,
	fetchChatHistory,
	generateChatClientId,
	listChatChannels,
	openChatSocket,
	requestBrowserNotificationPermission,
	showBrowserNotification,
	uploadChatAttachment,
} from "src/chatUtils";
import { publicState } from "src/publicState";
import { publicErrorMessage, publicStatus } from "src/publicUtils";
import { defineComponent } from "vue";

const NAME_STORAGE = "r2-explorer-chat-name";
const NOTIFY_STORAGE = "r2-explorer-chat-notify";
const RECONNECT_DELAYS = [1000, 2000, 5000, 30000];
const RESERVED_NAME_ERROR =
	"Names starting with admin- are reserved for administrators.";
const TYPING_WINDOW_MS = 4000;
const MAX_MESSAGE_CHARS = 4000;
const TOAST_MERGE_MS = 2000;
const AT_BOTTOM_PX = 40;
const MAX_NOTIFIED_IDS = 200;

function randomGuestName() {
	const suffix = Math.floor(1000 + Math.random() * 9000);
	return `Guest-${suffix}`;
}

/**
 * Mirror the server's `isReservedMemberName` (foundation/chat.ts): names equal
 * to `admin` or starting with `admin-` are only valid for verified dashboard
 * administrators. A non-admin sending such a name gets a 403 on the WebSocket
 * handshake, which the browser surfaces only as a close — hence it must be
 * filtered client-side before connecting, and stale localStorage values must
 * be discarded rather than replayed on every reconnect.
 */
function isReservedAdminName(raw) {
	if (typeof raw !== "string") return false;
	const normalized = raw.normalize("NFKC").trim().toLowerCase();
	return normalized === "admin" || normalized.startsWith("admin-");
}

function readStoredName() {
	try {
		const value = window.localStorage.getItem(NAME_STORAGE);
		const trimmed = value?.trim();
		return trimmed ? trimmed.slice(0, 32) : "";
	} catch {
		return "";
	}
}

/** Resolve a usable guest display name, discarding any stale reserved name. */
function resolveGuestName() {
	const stored = readStoredName();
	if (!stored) return randomGuestName();
	if (isReservedAdminName(stored)) {
		storeName("");
		return randomGuestName();
	}
	return stored;
}

function storeName(value) {
	try {
		if (value) window.localStorage.setItem(NAME_STORAGE, value);
		else window.localStorage.removeItem(NAME_STORAGE);
	} catch {
		// Private browsing can refuse storage; the name still works this session.
	}
}

export default defineComponent({
	name: "ChatWorkspace",
	data() {
		return {
			channels: [],
			activeChannelId: null,
			messages: [],
			hasMore: false,
			loadingHistory: false,
			loadingOlder: false,
			connected: false,
			connectionStatus: "connecting",
			connectionError: "",
			memberId: null,
			displayName: publicState.adminName
				? publicState.adminName
				: resolveGuestName(),
			newChannelName: "",
			channelError: "",
			creatingChannel: false,
			draft: "",
			sending: false,
			pending: [],
			uploading: false,
			uploadingName: "",
			uploadProgress: 0,
			expiredKeys: {},
			onlineMembers: [],
			typingUsers: {},
			nowTick: Date.now(),
			sendError: "",
			notificationState: "unsupported",
			desktopNotifyOn: false,
			unseenCount: 0,
			channelUnread: {},
			channelRefreshPending: false,
			atBottom: true,
			notifiedIds: [],
			lastToastAt: 0,
			noticeToastAt: {},
			ws: null,
			reconnectAttempt: 0,
			reconnectTimer: null,
			typingTimer: null,
			typingClock: null,
			lastTypingSentAt: 0,
			destroyed: false,
		};
	},
	computed: {
		chatEnabled() {
			return publicState.chatEnabled === true;
		},
		isAdmin() {
			return publicState.admin === true;
		},
		/**
		 * A server-issued `admin-<short>` session, as opposed to an open
		 * deployment where every visitor merely sees the moderation controls.
		 */
		isChatAdmin() {
			return this.isAdmin && Boolean(publicState.adminName);
		},
		activeChannel() {
			return (
				this.channels.find((channel) => channel.id === this.activeChannelId) ??
				null
			);
		},
		pendingList() {
			return this.pending;
		},
		draftLength() {
			return Array.from(this.draft).length;
		},
		canSend() {
			return Boolean(
				this.activeChannel &&
					this.connected &&
					!this.sending &&
					this.draft.trim().length > 0 &&
					this.draftLength <= MAX_MESSAGE_CHARS,
			);
		},
		connectionLabel() {
			if (this.connectionStatus === "connected") return "Connected";
			if (this.connectionStatus === "reconnecting") return "Reconnecting…";
			if (this.connectionStatus === "offline") return "Offline";
			return "Connecting…";
		},
		typingLabel() {
			const names = Object.values(this.typingUsers)
				.filter((entry) => this.nowTick - entry.at < TYPING_WINDOW_MS)
				.map((entry) => entry.name);
			if (!names.length) return "";
			return `${names.join(", ")} ${names.length === 1 ? "is" : "are"} typing…`;
		},
		unseenLabel() {
			return this.unseenCount === 1
				? "1 new message"
				: `${this.unseenCount} new messages`;
		},
	},
	watch: {
		chatEnabled(value) {
			if (value) {
				this.start();
			} else {
				this.stop();
			}
		},
	},
	created() {
		this.destroyed = false;
		this.initNotifications();
		if (this.chatEnabled) this.start();
		this.typingClock = setInterval(() => {
			this.nowTick = Date.now();
		}, 2000);
	},
	beforeUnmount() {
		this.destroyed = true;
		this.stop();
		if (this.typingClock) clearInterval(this.typingClock);
		this.typingClock = null;
	},
	methods: {
		async start() {
			if (this.ws || this.destroyed) return;
			await this.loadChannels();
			this.connect();
		},
		stop() {
			if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
			if (this.typingTimer) clearTimeout(this.typingTimer);
			this.typingTimer = null;
			const ws = this.ws;
			this.ws = null;
			this.connected = false;
			if (ws) {
				try {
					ws.close();
				} catch {
					// Already closed.
				}
			}
		},
		async loadChannels() {
			try {
				const answer = await listChatChannels();
				this.channels = answer?.channels ?? [];
				this.pruneChannelUnread();
				if (!this.activeChannelId && this.channels.length) {
					const preferred =
						this.channels.find((channel) => channel.name === "general") ??
						this.channels[0];
					this.activeChannelId = preferred.id;
					if (this.connected) this.subscribeActive();
				}
			} catch (error) {
				this.channelError = publicErrorMessage(error);
			}
		},
		pruneChannelUnread() {
			const next = {};
			let changed = false;
			for (const [channelId, count] of Object.entries(this.channelUnread)) {
				const channel = this.channels.find((entry) => entry.id === channelId);
				if (channel && !channel.archivedAt) {
					next[channelId] = count;
				} else {
					changed = true;
				}
			}
			if (changed) this.channelUnread = next;
		},
		connect() {
			if (this.destroyed) return;
			// A non-admin cannot use a reserved `admin-*` name: the server
			// rejects the handshake with 403, which the browser reports only as
			// a close and would otherwise loop forever. Sanitize before dialing.
			if (!this.isChatAdmin && isReservedAdminName(this.displayName)) {
				this.displayName = resolveGuestName();
				storeName("");
				this.connectionError = RESERVED_NAME_ERROR;
			}
			this.connectionStatus = "connecting";
			let ws;
			try {
				ws = openChatSocket(this.displayName);
			} catch (error) {
				this.connectionStatus = "offline";
				this.sendError = publicErrorMessage(error);
				return;
			}
			this.ws = ws;
			ws.addEventListener("open", () => {
				if (this.destroyed || this.ws !== ws) return;
				this.connected = true;
				this.connectionStatus = "connected";
				this.connectionError = "";
				this.reconnectAttempt = 0;
			});
			ws.addEventListener("message", (event) => {
				if (this.destroyed || this.ws !== ws) return;
				let payload;
				try {
					payload = JSON.parse(String(event.data));
				} catch {
					return;
				}
				this.handleSocketMessage(payload);
			});
			ws.addEventListener("close", () => {
				if (this.destroyed || this.ws !== ws) return;
				this.handleSocketClosed();
			});
			ws.addEventListener("error", () => {
				// A close event follows; reconnection is scheduled there.
			});
		},
		handleSocketClosed() {
			this.ws = null;
			this.connected = false;
			this.connectionStatus = "reconnecting";
			this.onlineMembers = [];
			this.scheduleReconnect();
		},
		scheduleReconnect() {
			if (this.destroyed || this.reconnectTimer) return;
			// A rejected handshake (e.g. 403 reserved name, 401 expired session)
			// is reported by the browser only as a close with no status code.
			// Stop after a bounded number of attempts instead of spinning at
			// "Reconnecting…" forever, and tell the user what to check.
			if (this.reconnectAttempt >= RECONNECT_DELAYS.length * 2) {
				this.connectionStatus = "offline";
				this.connectionError =
					this.connectionError ||
					"Could not connect to chat. Check your display name and session, then reload.";
				return;
			}
			const delay =
				RECONNECT_DELAYS[
					Math.min(this.reconnectAttempt, RECONNECT_DELAYS.length - 1)
				];
			this.reconnectAttempt += 1;
			this.reconnectTimer = setTimeout(() => {
				this.reconnectTimer = null;
				this.connect();
			}, delay);
		},
		subscribeActive() {
			if (!this.ws || !this.activeChannelId) return;
			this.ws.send(
				JSON.stringify({ type: "subscribe", channel: this.activeChannelId }),
			);
		},
		handleSocketMessage(payload) {
			switch (payload?.type) {
				case "welcome":
					this.memberId = payload.memberId ?? null;
					if (this.isChatAdmin && payload.name) {
						this.displayName = String(payload.name);
					}
					if (this.activeChannelId) this.subscribeActive();
					break;
				case "subscribed": {
					const channelId =
						typeof payload.channel === "string"
							? payload.channel
							: payload.channel?.id;
					if (channelId && channelId === this.activeChannelId) {
						this.onSubscribed();
					}
					break;
				}
				case "message":
					this.receiveMessage(payload.message);
					break;
				case "notify":
					this.receiveNotice(payload.message, payload.channelName);
					break;
				case "ack": {
					if (payload.clientId) {
						this.pending = this.pending.filter(
							(entry) => entry.clientId !== payload.clientId,
						);
					}
					if (payload.message) {
						this.receiveMessage(payload.message, { viaAck: true });
					}
					break;
				}
				case "error": {
					const message = payload.message ?? "Request failed";
					if (payload.clientId) {
						const entry = this.pending.find(
							(item) => item.clientId === payload.clientId,
						);
						if (entry) {
							entry.status = "failed";
							entry.error = message;
						}
					} else {
						this.sendError = message;
					}
					break;
				}
				case "presence":
					if (payload.channel === this.activeChannelId) {
						this.onlineMembers = payload.members ?? [];
					}
					break;
				case "message_deleted":
					if (payload.channel === this.activeChannelId) {
						this.messages = this.messages.filter(
							(message) => message.id !== payload.id,
						);
					}
					break;
				case "channel_cleared":
					if (payload.channel === this.activeChannelId) {
						this.messages = [];
						this.pending = [];
						this.hasMore = false;
					}
					break;
				case "channel_updated": {
					const updated = payload.channel;
					if (!updated) break;
					const index = this.channels.findIndex(
						(channel) => channel.id === updated.id,
					);
					if (index >= 0) {
						this.channels.splice(index, 1, updated);
						this.pruneChannelUnread();
					}
					break;
				}
				case "typing":
					if (
						payload.channel === this.activeChannelId &&
						payload.memberId &&
						payload.memberId !== this.memberId
					) {
						this.typingUsers[payload.memberId] = {
							name: payload.name || "Someone",
							at: Date.now(),
						};
						this.nowTick = Date.now();
					}
					break;
				default:
					break;
			}
		},
		receiveMessage(message, { viaAck = false } = {}) {
			if (!message || message.channel !== this.activeChannelId) return;
			if (this.messages.some((existing) => existing.id === message.id)) return;
			this.messages.push(message);
			if (this.isOwn(message)) {
				this.atBottom = true;
				this.$nextTick(() => this.scrollToBottom());
				return;
			}
			if (this.atBottom && this.isPageFocused()) {
				this.$nextTick(() => this.scrollToBottom());
				return;
			}
			if (!viaAck) this.maybeNotify(message);
			this.unseenCount += 1;
		},
		initNotifications() {
			this.notificationState = browserNotificationState();
			let stored = false;
			try {
				stored = window.localStorage.getItem(NOTIFY_STORAGE) === "on";
			} catch {
				// Private browsing can refuse storage; desktop notifications stay off.
			}
			this.desktopNotifyOn = this.notificationState === "granted" && stored;
		},
		async enableDesktopNotifications() {
			const result = await requestBrowserNotificationPermission();
			this.notificationState = result;
			if (result === "granted") {
				this.setDesktopNotify(true);
			} else if (result === "denied") {
				this.setDesktopNotify(false);
				this.$q.notify({
					type: "warning",
					message:
						"Desktop notifications are blocked in your browser settings.",
				});
			}
		},
		setDesktopNotify(on) {
			this.desktopNotifyOn = Boolean(on);
			try {
				if (this.desktopNotifyOn) {
					window.localStorage.setItem(NOTIFY_STORAGE, "on");
				} else {
					window.localStorage.removeItem(NOTIFY_STORAGE);
				}
			} catch {
				// Storage may be unavailable; the switch still works for this page.
			}
		},
		isPageFocused() {
			const visible = document.visibilityState !== "hidden";
			let focused = true;
			if (typeof document.hasFocus === "function") {
				try {
					focused = document.hasFocus();
				} catch {
					focused = true;
				}
			}
			return visible && focused;
		},
		markNotified(id) {
			this.notifiedIds.push(id);
			if (this.notifiedIds.length > MAX_NOTIFIED_IDS) {
				this.notifiedIds.splice(0, this.notifiedIds.length - MAX_NOTIFIED_IDS);
			}
		},
		maybeNotify(message) {
			if (!message?.id || this.notifiedIds.includes(message.id)) return;
			this.markNotified(message.id);
			const preview = chatMessagePreview(message);
			if (
				!this.isPageFocused() &&
				this.desktopNotifyOn &&
				this.notificationState === "granted"
			) {
				const shown = showBrowserNotification({
					title: message.name || "New chat message",
					body: preview,
					tag: message.id,
					onClick: () => this.onNotificationClick(),
				});
				if (shown) return;
			}
			this.showInPageToast(message, preview);
		},
		channelLabel(channelId, channelName = "") {
			const name =
				channelName ||
				this.channels.find((channel) => channel.id === channelId)?.name ||
				"";
			return name ? `#${name}` : "Another channel";
		},
		receiveNotice(message, channelName = "") {
			if (!message?.id || !message.channel) return;
			if (message.channel === this.activeChannelId) return;
			if (this.isOwn(message)) return;
			if (this.notifiedIds.includes(message.id)) return;
			this.markNotified(message.id);
			this.channelUnread = {
				...this.channelUnread,
				[message.channel]: (this.channelUnread[message.channel] ?? 0) + 1,
			};
			if (!this.channels.some((channel) => channel.id === message.channel)) {
				void this.refreshChannelsSoon();
			}
			this.notifyOtherChannel(message, channelName);
		},
		async refreshChannelsSoon() {
			if (this.channelRefreshPending) return;
			this.channelRefreshPending = true;
			try {
				await this.loadChannels();
			} finally {
				this.channelRefreshPending = false;
			}
		},
		notifyOtherChannel(message, channelName) {
			const preview = chatMessagePreview(message);
			const label = this.channelLabel(message.channel, channelName);
			const sender = message.name || "New chat message";
			if (
				!this.isPageFocused() &&
				this.desktopNotifyOn &&
				this.notificationState === "granted"
			) {
				const shown = showBrowserNotification({
					title: `${label} · ${sender}`,
					body: preview,
					tag: message.id,
					onClick: () => this.selectChannel(message.channel),
				});
				if (shown) return;
			}
			this.showInPageToast(message, preview, {
				channelLabel: label,
				channelId: message.channel,
			});
		},
		showInPageToast(
			message,
			preview,
			{ channelLabel = "", channelId = "" } = {},
		) {
			const now = Date.now();
			// Other-channel notices merge per channel so a burst in one channel
			// never hides another channel's toast, and they keep their own window
			// so they never swallow the toast for the channel on screen.
			if (channelId) {
				if (now - (this.noticeToastAt[channelId] ?? 0) < TOAST_MERGE_MS) {
					return;
				}
				const next = { [channelId]: now };
				for (const [id, at] of Object.entries(this.noticeToastAt)) {
					if (id !== channelId && now - at < TOAST_MERGE_MS) next[id] = at;
				}
				this.noticeToastAt = next;
			} else {
				if (now - this.lastToastAt < TOAST_MERGE_MS) return;
				this.lastToastAt = now;
			}
			const name = message.name || "Someone";
			const text = preview ? `${name}: ${preview}` : `${name} sent a message`;
			const options = {
				type: "info",
				message: channelLabel ? `${channelLabel} · ${text}` : text,
				position: "bottom-right",
				timeout: 4000,
			};
			if (channelId) {
				options.actions = [
					{
						label: "Open",
						color: "white",
						handler: () => this.selectChannel(channelId),
					},
				];
			}
			this.$q.notify(options);
		},
		onNotificationClick() {
			if (typeof window !== "undefined" && typeof window.focus === "function") {
				try {
					window.focus();
				} catch {
					// Browsers may refuse focus without a user gesture.
				}
			}
			this.jumpToLatest();
		},
		onMessagesScroll() {
			const list = this.$refs.messageList;
			if (!list) return;
			const distance = list.scrollHeight - list.scrollTop - list.clientHeight;
			const atBottom = distance <= AT_BOTTOM_PX;
			this.atBottom = atBottom;
			if (atBottom && this.unseenCount > 0) this.unseenCount = 0;
		},
		jumpToLatest() {
			this.atBottom = true;
			this.unseenCount = 0;
			this.$nextTick(() => this.scrollToBottom());
		},
		async onSubscribed() {
			const reconnect = this.messages.length > 0;
			if (reconnect) {
				await this.loadMissed();
			} else {
				await this.loadLatest();
			}
		},
		async loadLatest() {
			if (!this.activeChannelId) return;
			this.loadingHistory = true;
			try {
				const answer = await fetchChatHistory(this.activeChannelId, {
					limit: 50,
				});
				this.messages = answer?.messages ?? [];
				this.hasMore = Boolean(answer?.hasMore);
				this.$nextTick(() => this.scrollToBottom());
			} catch (error) {
				this.sendError = publicErrorMessage(error);
			} finally {
				this.loadingHistory = false;
			}
		},
		async loadMissed() {
			if (!this.activeChannelId) return;
			const last = this.messages[this.messages.length - 1];
			if (!last) return;
			try {
				const answer = await fetchChatHistory(this.activeChannelId, {
					after: last.id,
					limit: 100,
				});
				for (const message of answer?.messages ?? []) {
					if (!this.messages.some((existing) => existing.id === message.id)) {
						this.messages.push(message);
					}
				}
				this.hasMore = this.hasMore || Boolean(answer?.hasMore);
				this.$nextTick(() => this.scrollToBottom());
			} catch (error) {
				this.sendError = publicErrorMessage(error);
			}
		},
		async loadOlder() {
			if (!this.activeChannelId || !this.hasMore || this.loadingOlder) return;
			const first = this.messages[0];
			if (!first) return;
			this.loadingOlder = true;
			try {
				const answer = await fetchChatHistory(this.activeChannelId, {
					before: first.id,
					limit: 50,
				});
				const older = (answer?.messages ?? []).filter(
					(message) =>
						!this.messages.some((existing) => existing.id === message.id),
				);
				this.messages = [...older, ...this.messages];
				this.hasMore = Boolean(answer?.hasMore);
			} catch (error) {
				this.sendError = publicErrorMessage(error);
			} finally {
				this.loadingOlder = false;
			}
		},
		selectChannel(channelId) {
			if (channelId === this.activeChannelId) return;
			this.activeChannelId = channelId;
			this.messages = [];
			this.pending = [];
			this.hasMore = false;
			this.expiredKeys = {};
			this.typingUsers = {};
			this.onlineMembers = [];
			this.sendError = "";
			this.unseenCount = 0;
			this.atBottom = true;
			if (this.channelUnread[channelId]) {
				const next = { ...this.channelUnread };
				delete next[channelId];
				this.channelUnread = next;
			}
			if (!this.channels.some((channel) => channel.id === channelId)) {
				void this.loadChannels();
			}
			if (this.connected) this.subscribeActive();
		},
		async joinOrCreateChannel() {
			const name = this.newChannelName.trim();
			if (!name || this.creatingChannel) return;
			this.creatingChannel = true;
			this.channelError = "";
			try {
				const result = await createChatChannel(name);
				this.newChannelName = "";
				await this.loadChannels();
				if (result?.channel?.id) {
					const id = result.channel.id;
					if (id === this.activeChannelId) {
						this.messages = [];
						this.pending = [];
						if (this.connected) this.subscribeActive();
					} else {
						this.selectChannel(id);
					}
				}
			} catch (error) {
				const data = error?.response?.data;
				this.channelError = data?.message ?? publicErrorMessage(error);
			} finally {
				this.creatingChannel = false;
			}
		},
		onKeydown(event) {
			if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				this.send();
			}
		},
		onDraftInput() {
			if (!this.ws || !this.connected || !this.activeChannelId) return;
			const now = Date.now();
			if (now - this.lastTypingSentAt < 2000) return;
			this.lastTypingSentAt = now;
			this.ws.send(JSON.stringify({ type: "typing" }));
		},
		send() {
			if (!this.activeChannel || !this.connected) {
				this.sendError = "Not connected";
				return;
			}
			const body = this.draft;
			if (!body.trim()) return;
			if (Array.from(body).length > MAX_MESSAGE_CHARS) {
				this.sendError = `Messages are limited to ${MAX_MESSAGE_CHARS} characters`;
				return;
			}
			this.sendError = "";
			const clientId = generateChatClientId();
			this.pending.push({
				clientId,
				body,
				attachment: null,
				status: "sending",
				error: "",
			});
			this.draft = "";
			this.emitSend({ clientId, body, attachment: null });
		},
		emitSend(payload) {
			if (!this.ws || !this.connected) return;
			this.ws.send(
				JSON.stringify({
					type: "send",
					clientId: payload.clientId,
					body: payload.body,
					attachment: payload.attachment,
				}),
			);
		},
		retryPending(pending) {
			if (!this.connected) return;
			pending.status = "sending";
			pending.error = "";
			this.emitSend({
				clientId: pending.clientId,
				body: pending.body,
				attachment: pending.attachment,
			});
		},
		dropPending(clientId) {
			this.pending = this.pending.filter(
				(entry) => entry.clientId !== clientId,
			);
		},
		pickAttachment() {
			this.$refs.attachmentInput?.click();
		},
		async onAttachmentPicked(event) {
			const file = event.target.files?.[0];
			event.target.value = "";
			if (!file || !this.activeChannel) return;
			const limit = publicState.maxUploadBytes || 95 * 1024 * 1024;
			if (file.size > limit) {
				this.$q.notify({
					type: "negative",
					message: `${file.name} is larger than the per-file limit`,
				});
				return;
			}
			this.uploading = true;
			this.uploadingName = file.name;
			this.uploadProgress = 0;
			try {
				const result = await uploadChatAttachment(
					this.activeChannel.id,
					file,
					(progressEvent) => {
						if (progressEvent?.total) {
							this.uploadProgress = Math.min(
								100,
								Math.round((progressEvent.loaded / progressEvent.total) * 100),
							);
						}
					},
				);
				const body = this.draft;
				const clientId = generateChatClientId();
				const attachment = { key: result.key, name: file.name };
				this.pending.push({
					clientId,
					body,
					attachment,
					status: "sending",
					error: "",
				});
				this.draft = "";
				this.emitSend({ clientId, body, attachment });
			} catch (error) {
				this.$q.notify({
					type: "negative",
					message: publicErrorMessage(error),
				});
			} finally {
				this.uploading = false;
				this.uploadingName = "";
				this.uploadProgress = 0;
			}
		},
		removeMessage(message) {
			this.$q
				.dialog({
					title: "Delete message",
					message: "Delete this message and its attachment? There is no undo.",
					cancel: true,
					ok: { color: "negative", label: "Delete" },
				})
				.onOk(() => this.doDeleteMessage(message));
		},
		async doDeleteMessage(message) {
			try {
				await deleteChatMessage(message.id);
				this.messages = this.messages.filter((item) => item.id !== message.id);
			} catch (error) {
				this.$q.notify({
					type: "negative",
					message: publicErrorMessage(error),
				});
			}
		},
		confirmClearChannel() {
			if (!this.activeChannel) return;
			this.$q
				.dialog({
					title: "Clear channel",
					message: `Delete every message and attachment in "${this.activeChannel.name}"? There is no undo.`,
					cancel: true,
					ok: { color: "negative", label: "Clear" },
				})
				.onOk(() => this.doClearChannel());
		},
		async doClearChannel() {
			if (!this.activeChannel) return;
			try {
				await clearAdminChatChannel(this.activeChannel.id);
				this.messages = [];
				this.pending = [];
				this.hasMore = false;
				this.$q.notify({ type: "positive", message: "Channel cleared" });
				await this.loadChannels();
			} catch (error) {
				this.$q.notify({
					type: "negative",
					message: publicErrorMessage(error),
				});
			}
		},
		async toggleArchive() {
			if (!this.activeChannel) return;
			const archived = !this.activeChannel.archivedAt;
			try {
				const result = await archiveAdminChatChannel(
					this.activeChannel.id,
					archived,
				);
				if (result?.channel) {
					const index = this.channels.findIndex(
						(channel) => channel.id === result.channel.id,
					);
					if (index >= 0) this.channels.splice(index, 1, result.channel);
				}
			} catch (error) {
				this.$q.notify({
					type: "negative",
					message: publicErrorMessage(error),
				});
			}
		},
		async downloadAttachment(message) {
			const key = message.attachment?.key;
			if (!key) return;
			try {
				await checkChatAttachmentAvailable(key);
				window.location.href = chatAttachmentUrl(key);
			} catch (error) {
				if (publicStatus(error) === 404) {
					this.expiredKeys = { ...this.expiredKeys, [key]: true };
				} else {
					this.$q.notify({
						type: "negative",
						message: publicErrorMessage(error),
					});
				}
			}
		},
		isExpired(key) {
			return Boolean(this.expiredKeys[key]);
		},
		isOwn(message) {
			return Boolean(
				this.memberId && message.memberId && message.memberId === this.memberId,
			);
		},
		canDelete(message) {
			return this.isAdmin || this.isOwn(message);
		},
		applyName() {
			if (this.isChatAdmin) return;
			const next = String(this.displayName || "")
				.trim()
				.slice(0, 32);
			if (!next) {
				this.displayName = resolveGuestName();
				return;
			}
			if (isReservedAdminName(next)) {
				this.connectionError = RESERVED_NAME_ERROR;
				this.displayName = resolveGuestName();
				storeName("");
				return;
			}
			this.connectionError = "";
			this.displayName = next;
			storeName(next);
			if (this.ws && this.connected) {
				this.ws.send(JSON.stringify({ type: "name", name: next }));
			}
		},
		formatTime(timestamp) {
			const date = new Date(timestamp);
			if (Number.isNaN(date.getTime())) return "";
			return date.toLocaleTimeString([], {
				hour: "2-digit",
				minute: "2-digit",
			});
		},
		scrollToBottom() {
			const list = this.$refs.messageList;
			if (list && typeof list.scrollHeight === "number") {
				list.scrollTop = list.scrollHeight;
			}
		},
	},
});
</script>

<style scoped>
.chat-panel {
  display: flex;
  flex-direction: column;
}
.chat-messages {
  min-height: 320px;
  max-height: 60vh;
  overflow-y: auto;
}
.chat-message {
  margin-bottom: 10px;
  padding: 6px 10px;
  border-radius: 6px;
  background: #f5f5f5;
  max-width: 85%;
}
.chat-message.own {
  margin-left: auto;
  background: #e3f2fd;
}
.chat-message.pending {
  opacity: 0.75;
}
.chat-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #666;
}
.chat-author {
  font-weight: 600;
}
.chat-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  word-break: break-all;
  overflow-wrap: anywhere;
}
.chat-body {
  white-space: pre-wrap;
  word-break: break-word;
}
.new-messages-wrap {
  position: sticky;
  bottom: 8px;
  z-index: 2;
  display: flex;
  justify-content: center;
  pointer-events: none;
}
.new-messages-btn {
  pointer-events: auto;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
}
</style>
