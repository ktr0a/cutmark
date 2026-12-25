/* Cutmark — pure-JS offline ZIP archive builder (CRC-32 + UTF-8 STORE) */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});

  // Precompute IEEE 802.3 CRC-32 lookup table
  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    CRC_TABLE[n] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  const MAX_ZIP32_UINT16 = 0xffff;
  const MAX_ZIP32_UINT32 = 0xffffffff;

  function toDosDateTime(date) {
    const valid = date instanceof Date && Number.isFinite(date.getTime());
    const d = valid ? date : new Date();
    const year = Math.min(2107, Math.max(1980, d.getFullYear()));
    const dosTime =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((d.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  function sanitizeZipPath(rawPath) {
    const normalized = String(rawPath ?? '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    const segments = normalized
      .split('/')
      .filter((seg) => seg !== '' && seg !== '.' && seg !== '..');
    const cleanPath = segments.join('/');
    if (!cleanPath) {
      throw new Error('ZIP entry path is empty after sanitization');
    }
    return cleanPath;
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8');

  class ZipBuilder {
    constructor() {
      this._entries = [];
    }

    /**
     * Add a file entry to the ZIP archive. Overwrites existing entries with the
     * same normalized path in-place to prevent duplicate ZIP entries.
     * @param {string} path Forward-slash relative path inside the archive
     * @param {string|Uint8Array|ArrayBuffer} content
     * @param {Date} [mtime]
     */
    addFile(path, content, mtime) {
      const cleanPath = sanitizeZipPath(path);
      const nameBytes = encoder.encode(cleanPath);
      if (nameBytes.length > MAX_ZIP32_UINT16) {
        throw new Error(`ZIP entry path exceeds 65535 UTF-8 bytes (${nameBytes.length})`);
      }
      let data;
      if (typeof content === 'string') {
        data = encoder.encode(content);
      } else if (content instanceof Uint8Array) {
        data = content;
      } else if (content instanceof ArrayBuffer) {
        data = new Uint8Array(content);
      } else {
        throw new TypeError('Unsupported ZIP entry content type');
      }
      if (data.length > MAX_ZIP32_UINT32) {
        throw new Error('ZIP entry exceeds 4 GiB ZIP32 limit');
      }
      const { dosTime, dosDate } = toDosDateTime(mtime);
      const entry = {
        cleanPath,
        nameBytes,
        data,
        crc: crc32(data),
        dosTime,
        dosDate,
      };
      const existingIdx = this._entries.findIndex((e) => e.cleanPath === cleanPath);
      if (existingIdx !== -1) {
        this._entries[existingIdx] = entry;
      } else {
        this._entries.push(entry);
      }
    }

    /**
     * Build the ordered ZIP binary chunks without allocating a combined buffer.
     * @returns {{ parts: Uint8Array[], totalSize: number }}
     */
    _buildParts() {
      if (this._entries.length > MAX_ZIP32_UINT16) {
        throw new Error(`ZIP32 entry count limit exceeded (${this._entries.length} > ${MAX_ZIP32_UINT16})`);
      }

      const localParts = [];
      const centralParts = [];
      let offset = 0;

      for (const entry of this._entries) {
        const nameLen = entry.nameBytes.length;
        const dataLen = entry.data.length;

        if (offset > MAX_ZIP32_UINT32 || dataLen > MAX_ZIP32_UINT32) {
          throw new Error('ZIP32 4 GiB offset/size limit exceeded');
        }

        // Local file header (30 bytes + filename)
        const localHeader = new Uint8Array(30 + nameLen);
        const lv = new DataView(localHeader.buffer);
        lv.setUint32(0, 0x04034b50, true); // signature
        lv.setUint16(4, 20, true); // version needed (2.0)
        lv.setUint16(6, 0x0800, true); // general purpose bit flag: UTF-8
        lv.setUint16(8, 0, true); // compression: 0 = STORE
        lv.setUint16(10, entry.dosTime, true);
        lv.setUint16(12, entry.dosDate, true);
        lv.setUint32(14, entry.crc, true);
        lv.setUint32(18, dataLen, true);
        lv.setUint32(22, dataLen, true);
        lv.setUint16(26, nameLen, true);
        lv.setUint16(28, 0, true); // extra field length
        localHeader.set(entry.nameBytes, 30);

        localParts.push(localHeader, entry.data);

        // Central directory file header (46 bytes + filename)
        const centralHeader = new Uint8Array(46 + nameLen);
        const cv = new DataView(centralHeader.buffer);
        cv.setUint32(0, 0x02014b50, true); // signature
        cv.setUint16(4, 20, true); // version made by
        cv.setUint16(6, 20, true); // version needed
        cv.setUint16(8, 0x0800, true); // UTF-8 flag
        cv.setUint16(10, 0, true); // STORE
        cv.setUint16(12, entry.dosTime, true);
        cv.setUint16(14, entry.dosDate, true);
        cv.setUint32(16, entry.crc, true);
        cv.setUint32(20, dataLen, true);
        cv.setUint32(24, dataLen, true);
        cv.setUint16(28, nameLen, true);
        cv.setUint16(30, 0, true); // extra length
        cv.setUint16(32, 0, true); // comment length
        cv.setUint16(34, 0, true); // disk number start
        cv.setUint16(36, 0, true); // internal file attrs
        cv.setUint32(38, 0, true); // external file attrs
        cv.setUint32(42, offset, true); // relative offset of local header
        centralHeader.set(entry.nameBytes, 46);

        centralParts.push(centralHeader);
        offset += localHeader.length + dataLen;
        if (offset > MAX_ZIP32_UINT32) {
          throw new Error('ZIP32 4 GiB size limit exceeded');
        }
      }

      const centralStart = offset;
      let centralSize = 0;
      for (const part of centralParts) {
        centralSize += part.length;
      }

      const totalSize = centralStart + centralSize + 22;
      if (centralStart > MAX_ZIP32_UINT32 || centralSize > MAX_ZIP32_UINT32 || totalSize > MAX_ZIP32_UINT32) {
        throw new Error('ZIP32 4 GiB size limit exceeded');
      }

      // End of central directory record (22 bytes)
      const eocd = new Uint8Array(22);
      const ev = new DataView(eocd.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(4, 0, true); // disk number
      ev.setUint16(6, 0, true); // disk with central dir
      ev.setUint16(8, this._entries.length, true);
      ev.setUint16(10, this._entries.length, true);
      ev.setUint32(12, centralSize, true);
      ev.setUint32(16, centralStart, true);
      ev.setUint16(20, 0, true); // zip comment length

      const parts = [...localParts, ...centralParts, eocd];
      return { parts, totalSize };
    }

    /**
     * Build the final ZIP archive as a Uint8Array.
     * @returns {Uint8Array}
     */
    buildUint8Array() {
      const { parts, totalSize } = this._buildParts();
      const out = new Uint8Array(totalSize);
      let pos = 0;
      for (const p of parts) {
        out.set(p, pos);
        pos += p.length;
      }
      return out;
    }

    /**
     * Build the final ZIP archive directly as a Blob without allocating an
     * intermediate contiguous Uint8Array copy.
     * @returns {Blob}
     */
    buildBlob() {
      const { parts } = this._buildParts();
      return new Blob(parts, { type: 'application/zip' });
    }
  }

  /**
   * Extract a UTF-8 text file from a ZIP ArrayBuffer/Uint8Array (supports STORE & raw DEFLATE).
   * Matches either exact targetFilename or a trailing /targetFilename (case-insensitive, ignoring __MACOSX/).
   * Never throws unhandled errors; returns null if not found or invalid.
   * @param {ArrayBuffer|Uint8Array} arrayBuffer
   * @param {string} targetFilename
   * @returns {Promise<string|null>}
   */
  async function extractFileFromZip(arrayBuffer, targetFilename) {
    try {
      if (!targetFilename || typeof targetFilename !== 'string') return null;
      let bytes;
      if (ArrayBuffer.isView(arrayBuffer)) {
        bytes = new Uint8Array(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength);
      } else if (
        arrayBuffer instanceof ArrayBuffer ||
        Object.prototype.toString.call(arrayBuffer) === '[object ArrayBuffer]'
      ) {
        bytes = new Uint8Array(arrayBuffer);
      } else {
        return null;
      }
      if (bytes.length < 22) return null;

      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const targetLower = targetFilename.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
      if (!targetLower) return null;

      // Scan backwards for End of Central Directory (0x06054b50), up to 65,557 bytes from end
      const minEocdOffset = Math.max(0, bytes.length - 65557);
      let eocdOffset = -1;
      for (let i = bytes.length - 22; i >= minEocdOffset; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
          const commentLen = view.getUint16(i + 20, true);
          if (i + 22 + commentLen === bytes.length) {
            eocdOffset = i;
            break;
          }
        }
      }
      if (eocdOffset === -1) return null;

      const totalEntries = view.getUint16(eocdOffset + 10, true);
      const cdSize = view.getUint32(eocdOffset + 12, true);
      const cdOffset = view.getUint32(eocdOffset + 16, true);
      if (cdOffset + cdSize > bytes.length) return null;

      let pos = cdOffset;
      const cdEnd = cdOffset + cdSize;
      for (let idx = 0; idx < totalEntries && pos + 46 <= cdEnd; idx++) {
        if (view.getUint32(pos, true) !== 0x02014b50) break;

        const method = view.getUint16(pos + 10, true);
        const compressedSize = view.getUint32(pos + 20, true);
        const nameLen = view.getUint16(pos + 28, true);
        const extraLen = view.getUint16(pos + 30, true);
        const commentLen = view.getUint16(pos + 32, true);
        const localHeaderOffset = view.getUint32(pos + 42, true);
        const nextPos = pos + 46 + nameLen + extraLen + commentLen;
        if (pos + 46 + nameLen > bytes.length) break;

        const rawName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
        const normalizedName = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
        const lowerName = normalizedName.toLowerCase();
        pos = nextPos;

        if (lowerName.startsWith('__macosx/') || lowerName.includes('/__macosx/')) {
          continue;
        }
        if (lowerName !== targetLower && !lowerName.endsWith(`/${targetLower}`)) {
          continue;
        }

        if (localHeaderOffset + 30 > bytes.length) return null;
        if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) return null;
        const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
        const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > bytes.length) return null;

        const compressedSlice = bytes.subarray(dataStart, dataEnd);
        if (method === 0) {
          return decoder.decode(compressedSlice);
        }
        if (method === 8 && typeof DecompressionStream === 'function') {
          const ds = new DecompressionStream('deflate-raw');
          const writer = ds.writable.getWriter();
          const reader = ds.readable.getReader();
          const writeAll = (async () => {
            await writer.write(compressedSlice);
            await writer.close();
          })();
          const readAll = (async () => {
            const chunks = [];
            let totalLen = 0;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              chunks.push(value);
              totalLen += value.length;
            }
            const out = new Uint8Array(totalLen);
            let off = 0;
            for (const c of chunks) {
              out.set(c, off);
              off += c.length;
            }
            return out;
          })();
          const [, inflated] = await Promise.all([writeAll, readAll]);
          return decoder.decode(inflated);
        }
        return null;
      }

      return null;
    } catch {
      return null;
    }
  }

  Cutmark.ZipBuilder = ZipBuilder;
  Cutmark.extractFileFromZip = extractFileFromZip;
})(window);
