/**
 * ZIP writer for "download this folder".
 *
 * The archive is produced as a stream, one object at a time, because a folder
 * can hold far more than a Worker may buffer: assembling it in memory would
 * trade a working download for an out-of-memory 500 on exactly the folders
 * worth zipping. Streaming has one consequence worth stating up front: neither
 * the compressed size nor the CRC of an entry is known when its local header
 * is written, so every file is written with general-purpose bit 3 set and its
 * sizes are repeated in a data descriptor after the body. That is what the
 * format defines for streamed entries, and it is what every current extractor
 * reads; the alternative — reading each object twice to fill the header — would
 * double the R2 reads for no gain.
 *
 * Small entries are deflated; entries that are already compressed (images,
 * video, archives) are stored, since deflating them spends CPU to make them
 * very slightly larger. The compression budget below keeps a large folder from
 * turning into a CPU-time failure while still shrinking the text-like files
 * that dominate a typical folder.
 */

/** Entries per archive. Also keeps the count inside the non-ZIP64 range. */
export const ZIP_MAX_ENTRIES = 1000;

/**
 * Total uncompressed bytes per archive. Well below the 4 GiB offset limit that
 * would require ZIP64 records, and small enough that one request stays within
 * a Worker's lifetime.
 */
export const ZIP_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

/** Bytes (uncompressed input) the archive may spend on deflate, in total. */
const COMPRESSION_BUDGET_BYTES = 64 * 1024 * 1024;

/** Extensions whose contents are already compressed by their own format. */
const STORE_ONLY_EXTENSIONS = new Set([
	"7z",
	"aac",
	"apk",
	"avi",
	"avif",
	"br",
	"bz2",
	"docx",
	"flac",
	"gif",
	"gz",
	"heic",
	"ico",
	"jar",
	"jpeg",
	"jpg",
	"m4a",
	"mkv",
	"mov",
	"mp3",
	"mp4",
	"ogg",
	"opus",
	"otf",
	"pdf",
	"png",
	"pptx",
	"rar",
	"webm",
	"webp",
	"woff",
	"woff2",
	"xlsx",
	"xz",
	"zip",
]);

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;

/** Bit 3: sizes and CRC follow the body in a data descriptor. */
const FLAG_DATA_DESCRIPTOR = 0x0008;
/** Bit 11: the filename is UTF-8 rather than CP437. */
const FLAG_UTF8 = 0x0800;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

/** "Version 2.0", the oldest version that understands deflate. */
const VERSION = 20;
/** Made by Unix (3) with version 2.0, so external attributes carry a mode. */
const VERSION_MADE_BY = 0x0314;

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let index = 0; index < 256; index++) {
		let value = index;
		for (let bit = 0; bit < 8; bit++) {
			value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
		}
		table[index] = value >>> 0;
	}
	return table;
})();

/** Feed a chunk into a CRC-32 running value (start from `CRC_INITIAL`). */
export const CRC_INITIAL = 0xffffffff;

export function crc32Update(running: number, chunk: Uint8Array): number {
	let crc = running;
	for (let index = 0; index < chunk.length; index++) {
		crc = CRC_TABLE[(crc ^ chunk[index]) & 0xff] ^ (crc >>> 8);
	}
	return crc >>> 0;
}

/** Turn a running value into the CRC-32 the ZIP records carry. */
export function crc32Final(running: number): number {
	return (running ^ 0xffffffff) >>> 0;
}

/**
 * A key's path inside the archive, relative to the folder being downloaded.
 *
 * Returns null for anything that would escape the archive root. R2 keys are
 * arbitrary byte strings, and an extractor that honours `..` would write
 * outside the chosen destination — "zip slip" — so traversal segments are
 * dropped rather than passed through. Backslashes become separators because a
 * Windows extractor reads them as such.
 */
export function zipEntryName(key: string, folderPrefix: string): string | null {
	const relative = key.startsWith(folderPrefix)
		? key.slice(folderPrefix.length)
		: key;
	const parts = relative
		.replace(/\\/g, "/")
		.split("/")
		.filter((part) => part !== "" && part !== "." && part !== "..");
	if (parts.length === 0) return null;
	const name = parts.join("/");
	// A directory marker keeps its trailing slash so it is written as a
	// directory entry instead of a zero-byte file with a strange name.
	return relative.endsWith("/") ? `${name}/` : name;
}

/** Whether this entry is worth deflating, given what the archive has spent. */
export function shouldCompress(
	name: string,
	size: number,
	compressionSpent: number,
): boolean {
	if (size === 0) return false;
	if (compressionSpent + size > COMPRESSION_BUDGET_BYTES) return false;
	const base = name.endsWith("/") ? name.slice(0, -1) : name;
	const dot = base.lastIndexOf(".");
	if (dot === -1) return true;
	return !STORE_ONLY_EXTENSIONS.has(base.slice(dot + 1).toLowerCase());
}

function dosDateTime(value: Date | null): { time: number; date: number } {
	const date = value && !Number.isNaN(value.getTime()) ? value : null;
	if (!date) {
		// The DOS epoch: any earlier timestamp is unrepresentable.
		return { time: 0, date: (1 << 5) | 1 };
	}
	const year = date.getUTCFullYear();
	if (year < 1980) return { time: 0, date: (1 << 5) | 1 };
	return {
		time:
			(Math.floor(date.getUTCSeconds() / 2) & 0x1f) |
			((date.getUTCMinutes() & 0x3f) << 5) |
			((date.getUTCHours() & 0x1f) << 11),
		date:
			(date.getUTCDate() & 0x1f) |
			(((date.getUTCMonth() + 1) & 0x0f) << 5) |
			((Math.min(year, 2107) - 1980) << 9),
	};
}

function writer(size: number): { view: DataView; bytes: Uint8Array } {
	const bytes = new Uint8Array(size);
	return { bytes, view: new DataView(bytes.buffer) };
}

function localHeader(
	name: Uint8Array,
	method: number,
	dateTime: { time: number; date: number },
	streamed: boolean,
): Uint8Array {
	const { bytes, view } = writer(30 + name.length);
	view.setUint32(0, LOCAL_HEADER_SIGNATURE, true);
	view.setUint16(4, VERSION, true);
	view.setUint16(6, FLAG_UTF8 | (streamed ? FLAG_DATA_DESCRIPTOR : 0), true);
	view.setUint16(8, method, true);
	view.setUint16(10, dateTime.time, true);
	view.setUint16(12, dateTime.date, true);
	// CRC and both sizes stay zero for a streamed entry; the descriptor
	// carries the real values.
	view.setUint32(14, 0, true);
	view.setUint32(18, 0, true);
	view.setUint32(22, 0, true);
	view.setUint16(26, name.length, true);
	view.setUint16(28, 0, true);
	bytes.set(name, 30);
	return bytes;
}

function dataDescriptor(
	crc: number,
	compressedSize: number,
	uncompressedSize: number,
): Uint8Array {
	const { bytes, view } = writer(16);
	view.setUint32(0, DATA_DESCRIPTOR_SIGNATURE, true);
	view.setUint32(4, crc, true);
	view.setUint32(8, compressedSize, true);
	view.setUint32(12, uncompressedSize, true);
	return bytes;
}

function centralHeader(options: {
	name: Uint8Array;
	method: number;
	dateTime: { time: number; date: number };
	crc: number;
	compressedSize: number;
	uncompressedSize: number;
	offset: number;
	directory: boolean;
}): Uint8Array {
	const { bytes, view } = writer(46 + options.name.length);
	view.setUint32(0, CENTRAL_HEADER_SIGNATURE, true);
	view.setUint16(4, VERSION_MADE_BY, true);
	view.setUint16(6, VERSION, true);
	view.setUint16(8, FLAG_UTF8, true);
	view.setUint16(10, options.method, true);
	view.setUint16(12, options.dateTime.time, true);
	view.setUint16(14, options.dateTime.date, true);
	view.setUint32(16, options.crc, true);
	view.setUint32(20, options.compressedSize, true);
	view.setUint32(24, options.uncompressedSize, true);
	view.setUint16(28, options.name.length, true);
	view.setUint16(30, 0, true); // extra field length
	view.setUint16(32, 0, true); // comment length
	view.setUint16(34, 0, true); // disk number
	view.setUint16(36, 0, true); // internal attributes
	// High word: Unix mode. Low byte: the MS-DOS directory flag, which is what
	// older Windows extractors look at.
	view.setUint32(
		38,
		options.directory ? (0o040755 << 16) | 0x10 : 0o100644 << 16,
		true,
	);
	view.setUint32(42, options.offset, true);
	bytes.set(options.name, 46);
	return bytes;
}

function endOfCentralDirectory(
	entryCount: number,
	directorySize: number,
	directoryOffset: number,
): Uint8Array {
	const { bytes, view } = writer(22);
	view.setUint32(0, END_OF_CENTRAL_DIRECTORY_SIGNATURE, true);
	view.setUint16(4, 0, true); // this disk
	view.setUint16(6, 0, true); // disk with the directory
	view.setUint16(8, entryCount, true);
	view.setUint16(10, entryCount, true);
	view.setUint32(12, directorySize, true);
	view.setUint32(16, directoryOffset, true);
	view.setUint16(20, 0, true); // comment length
	return bytes;
}

/** One object to write. A null body means a directory entry. */
export interface ZipEntry {
	name: string;
	size: number;
	lastModified: Date | null;
	body: ReadableStream<Uint8Array> | null;
}

/**
 * Turn an async iterable of entries into the bytes of a ZIP archive.
 *
 * Entries are read one at a time: the generator only asks for the next entry
 * once the previous body has been written out, so a slow client slows the R2
 * reads rather than making the Worker hoard bodies.
 */
export function buildZip(
	entries: AsyncIterable<ZipEntry>,
): ReadableStream<Uint8Array> {
	const iterator = zipChunks(entries);
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const next = await iterator.next();
			if (next.done) {
				controller.close();
				return;
			}
			controller.enqueue(next.value);
		},
		async cancel() {
			await iterator.return?.(undefined);
		},
	});
}

async function* zipChunks(
	entries: AsyncIterable<ZipEntry>,
): AsyncGenerator<Uint8Array> {
	const encoder = new TextEncoder();
	const central: Uint8Array[] = [];
	let offset = 0;
	let entryCount = 0;
	let compressionSpent = 0;

	for await (const entry of entries) {
		const encodedName = encoder.encode(entry.name);
		const dateTime = dosDateTime(entry.lastModified);
		const directory = entry.body === null || entry.name.endsWith("/");

		if (directory) {
			const header = localHeader(encodedName, METHOD_STORE, dateTime, false);
			central.push(
				centralHeader({
					name: encodedName,
					method: METHOD_STORE,
					dateTime,
					crc: 0,
					compressedSize: 0,
					uncompressedSize: 0,
					offset,
					directory: true,
				}),
			);
			offset += header.length;
			entryCount += 1;
			yield header;
			continue;
		}

		const compress = shouldCompress(entry.name, entry.size, compressionSpent);
		const method = compress ? METHOD_DEFLATE : METHOD_STORE;
		const header = localHeader(encodedName, method, dateTime, true);
		const localOffset = offset;
		offset += header.length;
		yield header;

		let crc = CRC_INITIAL;
		let uncompressedSize = 0;
		let compressedSize = 0;

		if (compress) {
			compressionSpent += entry.size;
			const tap = new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, controller) {
					crc = crc32Update(crc, chunk);
					uncompressedSize += chunk.length;
					controller.enqueue(chunk);
				},
			});
			const deflated = entry.body
				? entry.body
						.pipeThrough(tap)
						.pipeThrough(new CompressionStream("deflate-raw"))
				: null;
			if (deflated) {
				const reader = deflated.getReader();
				while (true) {
					const read = await reader.read();
					if (read.done) break;
					compressedSize += read.value.length;
					offset += read.value.length;
					yield read.value;
				}
				reader.releaseLock();
			}
		} else if (entry.body) {
			const reader = entry.body.getReader();
			while (true) {
				const read = await reader.read();
				if (read.done) break;
				crc = crc32Update(crc, read.value);
				uncompressedSize += read.value.length;
				compressedSize += read.value.length;
				offset += read.value.length;
				yield read.value;
			}
			reader.releaseLock();
		}

		const finalCrc = crc32Final(crc);
		const descriptor = dataDescriptor(
			finalCrc,
			compressedSize,
			uncompressedSize,
		);
		offset += descriptor.length;
		yield descriptor;

		central.push(
			centralHeader({
				name: encodedName,
				method,
				dateTime,
				crc: finalCrc,
				compressedSize,
				uncompressedSize,
				offset: localOffset,
				directory: false,
			}),
		);
		entryCount += 1;
	}

	const directoryOffset = offset;
	let directorySize = 0;
	for (const record of central) {
		directorySize += record.length;
		yield record;
	}
	yield endOfCentralDirectory(entryCount, directorySize, directoryOffset);
}
