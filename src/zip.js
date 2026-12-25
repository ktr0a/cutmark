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

  const MAX_EXTRACT_BYTES = 50 * 1024 * 1024; // 50 MB decompressed size cap (prevents deflate bombs)
  const MAX_CD_BYTES = 32 * 1024 * 1024; // 32 MB Central Directory cap for slice-based extraction
  const DEFLATE_CHUNK_BYTES = 65536;

  function readUint64LE(view, offset) {
    const lo = view.getUint32(offset, true);
    const hi = view.getUint32(offset + 4, true);
    if (hi > 0x1fffff) return -1;
    return hi * 0x100000000 + lo;
  }

  /**
   * Parse ZIP64 Extra Field (0x0001) on a Central Directory entry when any
   * standard 32-bit/16-bit field holds the ZIP64 sentinel value.
   */
  function resolveZip64EntryFields(view, extraStart, extraLen, fields) {
    let { compressedSize, uncompressedSize, localHeaderOffset, diskStart } = fields;
    const needUncomp = uncompressedSize === MAX_ZIP32_UINT32;
    const needComp = compressedSize === MAX_ZIP32_UINT32;
    const needOffset = localHeaderOffset === MAX_ZIP32_UINT32;
    const needDisk = diskStart === MAX_ZIP32_UINT16;
    if (!needUncomp && !needComp && !needOffset && !needDisk) {
      return { ok: true, compressedSize, uncompressedSize, localHeaderOffset, diskStart };
    }

    const extraEnd = extraStart + extraLen;
    if (extraEnd > view.byteLength) return { ok: false };

    let pos = extraStart;
    while (pos + 4 <= extraEnd) {
      const headerId = view.getUint16(pos, true);
      const dataSize = view.getUint16(pos + 2, true);
      pos += 4;
      if (pos + dataSize > extraEnd) return { ok: false };

      if (headerId === 0x0001) {
        let cursor = pos;
        const blockEnd = pos + dataSize;
        if (needUncomp) {
          if (cursor + 8 > blockEnd) return { ok: false };
          uncompressedSize = readUint64LE(view, cursor);
          cursor += 8;
        }
        if (needComp) {
          if (cursor + 8 > blockEnd) return { ok: false };
          compressedSize = readUint64LE(view, cursor);
          cursor += 8;
        }
        if (needOffset) {
          if (cursor + 8 > blockEnd) return { ok: false };
          localHeaderOffset = readUint64LE(view, cursor);
          cursor += 8;
        }
        if (needDisk) {
          if (cursor + 4 > blockEnd) return { ok: false };
          diskStart = view.getUint32(cursor, true);
          cursor += 4;
        }
        if (uncompressedSize < 0 || compressedSize < 0 || localHeaderOffset < 0) {
          return { ok: false };
        }
        return { ok: true, compressedSize, uncompressedSize, localHeaderOffset, diskStart };
      }
      pos += dataSize;
    }

    return { ok: false };
  }

  function normalizeTargetFilename(targetFilename) {
    if (!targetFilename || typeof targetFilename !== 'string') return '';
    return targetFilename
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/^(?:\.\/)+/, '')
      .toLowerCase();
  }

  function findEocdOffset(view, totalLen) {
    const minEocdOffset = Math.max(0, totalLen - 65557);
    for (let i = totalLen - 22; i >= minEocdOffset; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        const commentLen = view.getUint16(i + 20, true);
        if (i + 22 + commentLen === totalLen) {
          return i;
        }
      }
    }
    return -1;
  }

  function findEntryInCentralDirectory(bytes, view, cdStart, cdEnd, totalEntries, targetLower) {
    let exactMatch = null;
    let nestedMatch = null;
    let pos = cdStart;

    for (let idx = 0; idx < totalEntries && pos + 46 <= cdEnd; idx++) {
      if (view.getUint32(pos, true) !== 0x02014b50) break;

      const flags = view.getUint16(pos + 8, true);
      const method = view.getUint16(pos + 10, true);
      const expectedCrc = view.getUint32(pos + 16, true);
      const rawCompSize = view.getUint32(pos + 20, true);
      const rawUncompSize = view.getUint32(pos + 24, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const rawDiskStart = view.getUint16(pos + 34, true);
      const rawLocalHeaderOffset = view.getUint32(pos + 42, true);

      const nameStart = pos + 46;
      const extraStart = nameStart + nameLen;
      const nextPos = extraStart + extraLen + commentLen;
      if (nextPos > cdEnd || nextPos > bytes.length) break;

      const rawName = decoder.decode(bytes.subarray(nameStart, extraStart));
      pos = nextPos;

      // Reject encrypted entries
      if ((flags & 0x0001) !== 0) continue;

      const normalizedName = rawName
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/^(?:\.\/)+/, '');
      const lowerName = normalizedName.toLowerCase();

      if (lowerName.startsWith('__macosx/') || lowerName.includes('/__macosx/')) {
        continue;
      }

      const isExact = lowerName === targetLower;
      const isNested = !isExact && lowerName.endsWith(`/${targetLower}`);
      if (!isExact && !isNested) continue;
      if (isExact && exactMatch) continue;
      if (isNested && (exactMatch || nestedMatch)) continue;

      const resolved = resolveZip64EntryFields(view, extraStart, extraLen, {
        compressedSize: rawCompSize,
        uncompressedSize: rawUncompSize,
        localHeaderOffset: rawLocalHeaderOffset,
        diskStart: rawDiskStart,
      });
      if (!resolved.ok) continue;

      const candidate = {
        method,
        expectedCrc,
        compressedSize: resolved.compressedSize,
        uncompressedSize: resolved.uncompressedSize,
        localHeaderOffset: resolved.localHeaderOffset,
      };

      if (isExact) {
        exactMatch = candidate;
      } else {
        nestedMatch = candidate;
      }
    }

    return exactMatch || nestedMatch;
  }

  async function decodeZipEntryPayload(compressedSlice, method, expectedCrc) {
    if (method === 0) {
      if (compressedSlice.length > MAX_EXTRACT_BYTES) return null;
      if (crc32(compressedSlice) !== expectedCrc) return null;
      return decoder.decode(compressedSlice);
    }

    if (method === 8 && typeof DecompressionStream === 'function') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const reader = ds.readable.getReader();
      let exceeded = false;

      const writeAll = (async () => {
        try {
          for (let off = 0; off < compressedSlice.length; off += DEFLATE_CHUNK_BYTES) {
            if (exceeded) break;
            const end = Math.min(off + DEFLATE_CHUNK_BYTES, compressedSlice.length);
            await writer.write(compressedSlice.subarray(off, end));
          }
          if (!exceeded) {
            await writer.close();
          }
        } catch {
          // Stream may abort when size cap is exceeded or deflate payload is corrupt
        }
      })();

      const readAll = (async () => {
        const chunks = [];
        let totalLen = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          totalLen += value.length;
          if (totalLen > MAX_EXTRACT_BYTES) {
            exceeded = true;
            try { await reader.cancel(); } catch { /* ignore */ }
            try { await writer.abort(); } catch { /* ignore */ }
            return null;
          }
          chunks.push(value);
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
      if (exceeded || !inflated) return null;
      if (crc32(inflated) !== expectedCrc) return null;
      return decoder.decode(inflated);
    }

    return null;
  }

  async function readBlobSlice(blob, start, end) {
    const buf = await blob.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  }

  /**
   * Extract a UTF-8 text file from a ZIP ArrayBuffer/Uint8Array (supports STORE, raw DEFLATE, and ZIP64).
   * - Rejects encrypted entries (flag bit 0x0001)
   * - Scans the entire Central Directory and prefers exact root path matches over nested suffix matches
   * - Ignores __MACOSX/ entries
   * - Enforces a 50 MB decompressed size cap (prevents deflate bombs)
   * - Verifies CRC-32 integrity for both STORE and DEFLATE entries
   * Never throws unhandled errors; returns null if not found or invalid.
   * @param {ArrayBuffer|Uint8Array} arrayBuffer
   * @param {string} targetFilename
   * @returns {Promise<string|null>}
   */
  async function extractFileFromZip(arrayBuffer, targetFilename) {
    try {
      const targetLower = normalizeTargetFilename(targetFilename);
      if (!targetLower) return null;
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
      const eocdOffset = findEocdOffset(view, bytes.length);
      if (eocdOffset === -1) return null;

      const eocdDisk = view.getUint16(eocdOffset + 4, true);
      const eocdCdDisk = view.getUint16(eocdOffset + 6, true);
      let totalEntries = view.getUint16(eocdOffset + 10, true);
      let cdSize = view.getUint32(eocdOffset + 12, true);
      let cdOffset = view.getUint32(eocdOffset + 16, true);

      const needsZip64 =
        eocdDisk === MAX_ZIP32_UINT16 ||
        eocdCdDisk === MAX_ZIP32_UINT16 ||
        totalEntries === MAX_ZIP32_UINT16 ||
        cdSize === MAX_ZIP32_UINT32 ||
        cdOffset === MAX_ZIP32_UINT32;

      if (needsZip64) {
        if (eocdOffset < 20) return null;
        const locOffset = eocdOffset - 20;
        if (view.getUint32(locOffset, true) !== 0x07064b50) return null;
        const zip64EocdOffset = readUint64LE(view, locOffset + 8);
        if (zip64EocdOffset < 0 || zip64EocdOffset + 56 > bytes.length) return null;
        if (view.getUint32(zip64EocdOffset, true) !== 0x06064b50) return null;

        const z64Entries = readUint64LE(view, zip64EocdOffset + 32);
        const z64CdSize = readUint64LE(view, zip64EocdOffset + 40);
        const z64CdOffset = readUint64LE(view, zip64EocdOffset + 48);
        if (z64Entries < 0 || z64CdSize < 0 || z64CdOffset < 0) return null;

        totalEntries = z64Entries;
        cdSize = z64CdSize;
        cdOffset = z64CdOffset;
      }

      if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > bytes.length) return null;

      const chosen = findEntryInCentralDirectory(
        bytes,
        view,
        cdOffset,
        cdOffset + cdSize,
        totalEntries,
        targetLower,
      );
      if (!chosen) return null;

      if (
        chosen.uncompressedSize < 0 ||
        chosen.compressedSize < 0 ||
        chosen.uncompressedSize > MAX_EXTRACT_BYTES ||
        chosen.compressedSize > MAX_EXTRACT_BYTES
      ) {
        return null;
      }
      if (chosen.localHeaderOffset < 0 || chosen.localHeaderOffset + 30 > bytes.length) return null;
      if (view.getUint32(chosen.localHeaderOffset, true) !== 0x04034b50) return null;

      const lhFlags = view.getUint16(chosen.localHeaderOffset + 6, true);
      if ((lhFlags & 0x0001) !== 0) return null;

      const lhNameLen = view.getUint16(chosen.localHeaderOffset + 26, true);
      const lhExtraLen = view.getUint16(chosen.localHeaderOffset + 28, true);
      const dataStart = chosen.localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const dataEnd = dataStart + chosen.compressedSize;
      if (dataStart < 0 || dataEnd > bytes.length) return null;

      const compressedSlice = bytes.subarray(dataStart, dataEnd);
      return await decodeZipEntryPayload(compressedSlice, chosen.method, chosen.expectedCrc);
    } catch {
      return null;
    }
  }

  /**
   * Slice-only UTF-8 text extraction from a File/Blob ZIP archive without buffering the full file.
   * Reads only: tail EOCD window (+ optional ZIP64 EOCD), Central Directory slice, 30-byte Local
   * File Header, and exact compressed entry payload. Supports STORE, raw DEFLATE, and ZIP64.
   * Never throws unhandled errors; returns null if not found or invalid.
   * @param {Blob} blob
   * @param {string} targetFilename
   * @returns {Promise<string|null>}
   */
  async function extractFileFromZipBlob(blob, targetFilename) {
    try {
      const targetLower = normalizeTargetFilename(targetFilename);
      if (!targetLower) return null;
      if (!blob || typeof blob.slice !== 'function' || !Number.isFinite(blob.size) || blob.size < 22) {
        return null;
      }

      const totalSize = blob.size;
      const tailLen = Math.min(totalSize, 65557);
      const tailStart = totalSize - tailLen;
      const tailBytes = await readBlobSlice(blob, tailStart, totalSize);
      if (tailBytes.length < 22) return null;

      const tailView = new DataView(tailBytes.buffer, tailBytes.byteOffset, tailBytes.byteLength);
      const eocdRelOffset = findEocdOffset(tailView, tailBytes.length);
      if (eocdRelOffset === -1) return null;

      const eocdGlobalOffset = tailStart + eocdRelOffset;
      const eocdDisk = tailView.getUint16(eocdRelOffset + 4, true);
      const eocdCdDisk = tailView.getUint16(eocdRelOffset + 6, true);
      let totalEntries = tailView.getUint16(eocdRelOffset + 10, true);
      let cdSize = tailView.getUint32(eocdRelOffset + 12, true);
      let cdOffset = tailView.getUint32(eocdRelOffset + 16, true);

      const needsZip64 =
        eocdDisk === MAX_ZIP32_UINT16 ||
        eocdCdDisk === MAX_ZIP32_UINT16 ||
        totalEntries === MAX_ZIP32_UINT16 ||
        cdSize === MAX_ZIP32_UINT32 ||
        cdOffset === MAX_ZIP32_UINT32;

      if (needsZip64) {
        if (eocdGlobalOffset < 20) return null;
        let locView;
        let locOffsetInView;
        if (eocdRelOffset >= 20) {
          locView = tailView;
          locOffsetInView = eocdRelOffset - 20;
        } else {
          const locBytes = await readBlobSlice(blob, eocdGlobalOffset - 20, eocdGlobalOffset);
          if (locBytes.length < 20) return null;
          locView = new DataView(locBytes.buffer, locBytes.byteOffset, locBytes.byteLength);
          locOffsetInView = 0;
        }
        if (locView.getUint32(locOffsetInView, true) !== 0x07064b50) return null;

        const zip64EocdOffset = readUint64LE(locView, locOffsetInView + 8);
        if (zip64EocdOffset < 0 || zip64EocdOffset + 56 > totalSize) return null;

        let z64View;
        let z64OffsetInView;
        if (zip64EocdOffset >= tailStart && zip64EocdOffset + 56 <= totalSize) {
          z64View = tailView;
          z64OffsetInView = zip64EocdOffset - tailStart;
        } else {
          const z64Bytes = await readBlobSlice(blob, zip64EocdOffset, zip64EocdOffset + 56);
          if (z64Bytes.length < 56) return null;
          z64View = new DataView(z64Bytes.buffer, z64Bytes.byteOffset, z64Bytes.byteLength);
          z64OffsetInView = 0;
        }
        if (z64View.getUint32(z64OffsetInView, true) !== 0x06064b50) return null;

        const z64Entries = readUint64LE(z64View, z64OffsetInView + 32);
        const z64CdSize = readUint64LE(z64View, z64OffsetInView + 40);
        const z64CdOffset = readUint64LE(z64View, z64OffsetInView + 48);
        if (z64Entries < 0 || z64CdSize < 0 || z64CdOffset < 0) return null;

        totalEntries = z64Entries;
        cdSize = z64CdSize;
        cdOffset = z64CdOffset;
      }

      if (cdOffset < 0 || cdSize <= 0 || cdSize > MAX_CD_BYTES || cdOffset + cdSize > totalSize) {
        return null;
      }

      let cdBytes;
      let cdView;
      let cdRelStart;
      if (cdOffset >= tailStart && cdOffset + cdSize <= totalSize) {
        cdBytes = tailBytes;
        cdView = tailView;
        cdRelStart = cdOffset - tailStart;
      } else {
        cdBytes = await readBlobSlice(blob, cdOffset, cdOffset + cdSize);
        if (cdBytes.length < cdSize) return null;
        cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
        cdRelStart = 0;
      }

      const chosen = findEntryInCentralDirectory(
        cdBytes,
        cdView,
        cdRelStart,
        cdRelStart + cdSize,
        totalEntries,
        targetLower,
      );
      if (!chosen) return null;

      if (
        chosen.uncompressedSize < 0 ||
        chosen.compressedSize < 0 ||
        chosen.uncompressedSize > MAX_EXTRACT_BYTES ||
        chosen.compressedSize > MAX_EXTRACT_BYTES
      ) {
        return null;
      }
      if (chosen.localHeaderOffset < 0 || chosen.localHeaderOffset + 30 > totalSize) return null;

      const lhBytes = await readBlobSlice(blob, chosen.localHeaderOffset, chosen.localHeaderOffset + 30);
      if (lhBytes.length < 30) return null;
      const lhView = new DataView(lhBytes.buffer, lhBytes.byteOffset, lhBytes.byteLength);
      if (lhView.getUint32(0, true) !== 0x04034b50) return null;

      const lhFlags = lhView.getUint16(6, true);
      if ((lhFlags & 0x0001) !== 0) return null;

      const lhNameLen = lhView.getUint16(26, true);
      const lhExtraLen = lhView.getUint16(28, true);
      const dataStart = chosen.localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const dataEnd = dataStart + chosen.compressedSize;
      if (dataStart < 0 || dataEnd > totalSize) return null;

      const compressedSlice = await readBlobSlice(blob, dataStart, dataEnd);
      if (compressedSlice.length !== chosen.compressedSize) return null;

      return await decodeZipEntryPayload(compressedSlice, chosen.method, chosen.expectedCrc);
    } catch {
      return null;
    }
  }

  Cutmark.ZipBuilder = ZipBuilder;
  Cutmark.extractFileFromZip = extractFileFromZip;
  Cutmark.extractFileFromZipBlob = extractFileFromZipBlob;
  Cutmark.crc32 = crc32;
})(window);
