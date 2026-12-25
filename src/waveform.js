/* Cutmark — streaming ISO-BMFF (MP4/MOV/M4V) audio-track waveform extractor (<40 MB RAM for 1–4 GB files) */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const clamp =
    (Cutmark.utils && Cutmark.utils.clamp) ||
    function (val, min, max) {
      return Math.max(min, Math.min(max, val));
    };

  const MAX_TOP_BOXES = 4096;
  const MAX_CHILD_BOXES = 4096;
  const MAX_MOOV_BYTES = 64 * 1024 * 1024;
  const MAX_SLICE_BYTES = 2 * 1024 * 1024;
  const STREAM_BATCH_BYTES = MAX_SLICE_BYTES;
  const STREAM_MERGE_GAP_BYTES = 64 * 1024;
  const MAX_COMPRESSED_STREAM_BYTES = 64 * 1024 * 1024;
  const TARGET_STRIDED_COMPRESSED_BYTES = 48 * 1024 * 1024;
  const MAX_PCM_STREAM_BYTES = 128 * 1024 * 1024;
  const TARGET_STRIDED_PCM_BYTES = 64 * 1024 * 1024;
  const MAX_BINS = 72000;
  const MAX_FRAG_TOP_BOXES = 131072;
  const MAX_MOOF_COUNT = 32768;
  const MAX_SINGLE_MOOF_BYTES = 4 * 1024 * 1024;
  const MAX_TOTAL_MOOF_BYTES = 64 * 1024 * 1024;
  const MAX_FMP4_SAMPLES = 2000000;
  const MAX_WEBAUDIO_BYTES = 300 * 1024 * 1024;
  const MAX_WEBAUDIO_DURATION_SEC = 1800;

  const ISO_TOP_BOXES = new Set([
    'ftyp',
    'styp',
    'wide',
    'free',
    'skip',
    'moov',
    'moof',
    'mdat',
    'sidx',
    'mfra',
    'emsg',
    'prft',
    'pnot',
    'uuid',
    'meta',
    'pdin',
  ]);

  const PCM_FOURCCS = new Set(['sowt', 'twos', 'fl32', 'lpcm', 'raw ', 'in24', 'in32']);
  const WEBCODECS_FOURCCS = new Set(['mp4a', 'Opus', 'mp3 ', '.mp3', 'fLaC', 'alac']);
  const AAC_SAMPLE_RATES = [
    96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
  ];

  function isSupportedAudioFourcc(fourcc) {
    return PCM_FOURCCS.has(fourcc) || WEBCODECS_FOURCCS.has(fourcc);
  }

  let activeAudioCtx = null;
  let activeAudioDecoder = null;
  let activeDecodeSeq = 0;

  function abortWaveformDecode() {
    activeDecodeSeq += 1;

    const ctx = activeAudioCtx;
    activeAudioCtx = null;
    if (ctx && typeof ctx.close === 'function') {
      try {
        const res = ctx.close();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {
        // ignore close errors
      }
    }

    const dec = activeAudioDecoder;
    activeAudioDecoder = null;
    if (dec && typeof dec.close === 'function') {
      try {
        if (dec.state !== 'closed') dec.close();
      } catch {
        // ignore close errors
      }
    }
  }

  function readFourCC(view, offset) {
    return String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
  }

  function readUint64(view, offset) {
    const hi = view.getUint32(offset, false);
    const lo = view.getUint32(offset + 4, false);
    return hi * 4294967296 + lo;
  }

  async function readSlice(file, start, end) {
    const s = Math.max(0, Math.floor(start));
    const e = Math.min(file.size, Math.floor(end));
    if (e <= s) return new Uint8Array(0);
    const blob = file.slice(s, e);
    if (typeof blob.arrayBuffer === 'function') {
      const ab = await blob.arrayBuffer();
      return new Uint8Array(ab);
    }
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(new Uint8Array(fr.result));
      fr.onerror = () => reject(fr.error || new Error('Failed to read file slice'));
      fr.readAsArrayBuffer(blob);
    });
  }

  async function probeIsoBmff(file) {
    if (!file || typeof file.slice !== 'function' || !Number.isFinite(file.size) || file.size < 8) {
      return false;
    }
    const probeLen = Math.min(16, file.size);
    const bytes = await readSlice(file, 0, probeLen);
    if (bytes.byteLength < 8) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size32 = view.getUint32(0, false);
    const type = readFourCC(view, 4);
    if (!ISO_TOP_BOXES.has(type)) return false;

    if (size32 === 1) {
      if (bytes.byteLength < 16) return false;
      const largeSize = readUint64(view, 8);
      return Number.isFinite(largeSize) && largeSize >= 16 && largeSize <= file.size;
    }
    if (size32 === 0) {
      return true;
    }
    return size32 >= 8 && size32 <= file.size;
  }

  async function findMoovBox(file, isAborted) {
    let pos = 0;
    let count = 0;

    while (pos + 8 <= file.size && count < MAX_TOP_BOXES) {
      if (isAborted()) throw new Error('Waveform decode aborted');

      const hdrRead = Math.min(16, file.size - pos);
      const hdrBytes = await readSlice(file, pos, pos + hdrRead);
      if (hdrBytes.byteLength < 8) break;

      const view = new DataView(hdrBytes.buffer, hdrBytes.byteOffset, hdrBytes.byteLength);
      const size32 = view.getUint32(0, false);
      const type = readFourCC(view, 4);

      let boxSize;
      let hdrSize;
      if (size32 === 1) {
        if (hdrBytes.byteLength < 16) break;
        boxSize = readUint64(view, 8);
        hdrSize = 16;
        if (!Number.isFinite(boxSize) || boxSize < 16) break;
      } else if (size32 === 0) {
        boxSize = file.size - pos;
        hdrSize = 8;
        if (boxSize < 8) break;
      } else {
        if (size32 < 8) break;
        boxSize = size32;
        hdrSize = 8;
      }

      if (pos + boxSize > file.size || pos + boxSize <= pos) break;

      if (type === 'moov') {
        if (boxSize > MAX_MOOV_BYTES) {
          throw new Error('MP4 moov atom exceeds 64 MB safety cap');
        }
        const payload = await readSlice(file, pos + hdrSize, pos + boxSize);
        if (isAborted()) throw new Error('Waveform decode aborted');
        return {
          offset: pos,
          size: boxSize,
          data: payload,
        };
      }

      pos += boxSize;
      count += 1;
    }

    return null;
  }

  function iterateBoxes(bytes, view, start, end) {
    const boxes = [];
    let pos = start;
    let count = 0;
    const limit = Math.min(end, bytes.byteLength);

    while (pos + 8 <= limit && count < MAX_CHILD_BOXES) {
      const size32 = view.getUint32(pos, false);
      const type = readFourCC(view, pos + 4);
      let boxSize;
      let hdrSize;

      if (size32 === 1) {
        if (pos + 16 > limit) break;
        boxSize = readUint64(view, pos + 8);
        hdrSize = 16;
        if (!Number.isFinite(boxSize) || boxSize < 16) break;
      } else if (size32 === 0) {
        boxSize = limit - pos;
        hdrSize = 8;
        if (boxSize < 8) break;
      } else {
        if (size32 < 8) break;
        boxSize = size32;
        hdrSize = 8;
      }

      const boxEnd = pos + boxSize;
      if (boxEnd > limit || boxEnd <= pos) break;

      boxes.push({
        type,
        start: pos,
        dataStart: pos + hdrSize,
        end: boxEnd,
        size: boxSize,
      });

      pos = boxEnd;
      count += 1;
    }

    return boxes;
  }

  function findFirstBox(boxes, type) {
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].type === type) return boxes[i];
    }
    return null;
  }

  function readDescrLen(bytes, pos, end) {
    let len = 0;
    let count = 0;
    while (pos < end && count < 4) {
      const b = bytes[pos++];
      len = (len << 7) | (b & 0x7f);
      count += 1;
      if ((b & 0x80) === 0) break;
    }
    return { len, nextPos: pos };
  }

  function parseEsds(bytes, dataStart, end) {
    // FullBox: 4 bytes version + flags
    let pos = dataStart + 4;
    if (pos >= end) return null;

    let objectTypeIndication = 0;
    let asc = null;

    function walkDescriptors(startPos, endPos, depth) {
      if (depth > 4) return;
      let p = startPos;
      while (p + 2 <= endPos) {
        const tag = bytes[p++];
        const { len, nextPos } = readDescrLen(bytes, p, endPos);
        p = nextPos;
        const dEnd = Math.min(endPos, p + len);
        if (dEnd <= p) break;

        if (tag === 0x03) {
          // ES_DescrTag
          let inner = p + 3; // 2 bytes ES_ID + 1 byte flags
          if (inner <= dEnd) {
            const flags = bytes[p + 2];
            if (flags & 0x80) inner += 2; // streamDependenceFlag
            if (flags & 0x40 && inner < dEnd) {
              const urlLen = bytes[inner];
              inner += 1 + urlLen;
            }
            if (flags & 0x20) inner += 2; // OCRstreamFlag
            if (inner < dEnd) {
              walkDescriptors(inner, dEnd, depth + 1);
            }
          }
        } else if (tag === 0x04) {
          // DecoderConfigDescrTag
          if (p + 13 <= dEnd) {
            objectTypeIndication = bytes[p];
            walkDescriptors(p + 13, dEnd, depth + 1);
          }
        } else if (tag === 0x05) {
          // DecSpecificInfoTag (AudioSpecificConfig)
          asc = bytes.slice(p, dEnd);
        }

        p = dEnd;
      }
    }

    walkDescriptors(pos, end, 0);

    let audioObjectType = 0;
    let ascSampleRate = 0;
    let ascChannels = 0;
    if (asc && asc.byteLength >= 2) {
      let aot = (asc[0] >>> 3) & 0x1f;
      if (aot === 31 && asc.byteLength >= 3) {
        aot = 32 + (((asc[0] & 0x07) << 3) | ((asc[1] >>> 5) & 0x07));
      } else {
        const freqIdx = ((asc[0] & 0x07) << 1) | ((asc[1] >>> 7) & 0x01);
        if (freqIdx < AAC_SAMPLE_RATES.length) {
          ascSampleRate = AAC_SAMPLE_RATES[freqIdx];
          const chCfg = (asc[1] >>> 3) & 0x0f;
          ascChannels = chCfg === 7 ? 8 : chCfg;
        } else if (freqIdx === 15 && asc.byteLength >= 5) {
          ascSampleRate =
            ((asc[1] & 0x7f) << 17) | (asc[2] << 9) | (asc[3] << 1) | ((asc[4] >>> 7) & 0x01);
          const chCfg = (asc[4] >>> 3) & 0x0f;
          ascChannels = chCfg === 7 ? 8 : chCfg;
        }
      }
      audioObjectType = aot;
    }

    return {
      objectTypeIndication,
      audioObjectType,
      asc,
      ascSampleRate,
      ascChannels,
    };
  }

  function buildOpusHeadFromDOps(dopsBytes) {
    if (!dopsBytes || dopsBytes.byteLength < 11) return null;
    const view = new DataView(dopsBytes.buffer, dopsBytes.byteOffset, dopsBytes.byteLength);
    const channels = view.getUint8(1);
    const preSkip = view.getUint16(2, false);
    const inputSampleRate = view.getUint32(4, false);
    const outputGain = view.getInt16(8, false);
    const mappingFamily = view.getUint8(10);
    const extraLen = dopsBytes.byteLength - 11;

    const head = new Uint8Array(19 + extraLen);
    // "OpusHead"
    head[0] = 0x4f;
    head[1] = 0x70;
    head[2] = 0x75;
    head[3] = 0x73;
    head[4] = 0x48;
    head[5] = 0x65;
    head[6] = 0x61;
    head[7] = 0x64;
    const hv = new DataView(head.buffer);
    hv.setUint8(8, 1); // version
    hv.setUint8(9, channels);
    hv.setUint16(10, preSkip, true);
    hv.setUint32(12, inputSampleRate, true);
    hv.setInt16(16, outputGain, true);
    hv.setUint8(18, mappingFamily);
    if (extraLen > 0) {
      head.set(dopsBytes.subarray(11), 19);
    }
    return head;
  }

  function getCodecAuthoritativeSampleSize(fourcc) {
    if (fourcc === 'raw ') return 8;
    if (fourcc === 'in24') return 24;
    if (fourcc === 'in32' || fourcc === 'fl32') return 32;
    return 0;
  }

  function parseStsd(bytes, view, box) {
    // FullBox: 4 bytes version+flags + 4 bytes entryCount
    if (box.dataStart + 8 > box.end) return null;
    const entryCount = view.getUint32(box.dataStart + 4, false);
    if (entryCount < 1) return null;

    const entryStart = box.dataStart + 8;
    if (entryStart + 8 > box.end) return null;
    const entrySize = view.getUint32(entryStart, false);
    if (entrySize < 8 || entryStart + entrySize > box.end) return null;

    const fourcc = readFourCC(view, entryStart + 4);
    const entryEnd = entryStart + entrySize;
    const ed = entryStart + 8;

    if (ed + 28 > entryEnd) {
      return {
        fourcc,
        channelCount: 2,
        sampleSize: getCodecAuthoritativeSampleSize(fourcc) || 16,
        sampleRate: 48000,
        bytesPerFrame: 0,
        lpcmFlags: 0,
        littleEndianFlag: null,
        esds: null,
        description: null,
      };
    }

    const qtVersion = view.getUint16(ed + 8, false);
    let channelCount = view.getUint16(ed + 16, false) || 2;
    const rawSampleSize = view.getUint16(ed + 18, false);
    let sampleSize = rawSampleSize || 16;
    let sampleRate = view.getUint32(ed + 24, false) / 65536;
    let bytesPerFrame = 0;
    let lpcmFlags = 0;
    let childStart = ed + 28;

    if (qtVersion === 1 && ed + 44 <= entryEnd) {
      bytesPerFrame = view.getUint32(ed + 36, false);
      const bytesPerSample = view.getUint32(ed + 40, false);
      if (bytesPerSample > 0 && bytesPerSample <= 8) {
        sampleSize = bytesPerSample * 8;
      } else if (
        bytesPerFrame > 0 &&
        channelCount > 0 &&
        bytesPerFrame % channelCount === 0 &&
        PCM_FOURCCS.has(fourcc)
      ) {
        const inferredBps = bytesPerFrame / channelCount;
        if (inferredBps >= 1 && inferredBps <= 8) {
          sampleSize = inferredBps * 8;
        }
      }
      childStart = ed + 44;
    } else if (qtVersion === 2 && ed + 64 <= entryEnd) {
      const sizeOfStructOnly = view.getUint32(ed + 28, false);
      const srFloat = view.getFloat64(ed + 32, false);
      if (Number.isFinite(srFloat) && srFloat > 0) sampleRate = srFloat;
      const ch32 = view.getUint32(ed + 40, false);
      if (ch32 > 0) channelCount = ch32;
      // ed + 44 is always7F000000
      const bits32 = view.getUint32(ed + 48, false);
      if (bits32 > 0) sampleSize = bits32;
      lpcmFlags = view.getUint32(ed + 52, false);
      bytesPerFrame = view.getUint32(ed + 56, false);
      // sizeOfStructOnly counts from entryStart (typically 72 => ed + 64)
      const structSize = Math.max(72, sizeOfStructOnly || 72);
      childStart = Math.min(entryEnd, Math.max(ed + 64, entryStart + structSize));
    }

    const codecBits = getCodecAuthoritativeSampleSize(fourcc);
    if (codecBits > 0) {
      sampleSize = codecBits;
    }

    let esds = null;
    let description = null;
    let dops = null;
    let dfla = null;
    let alacCookie = null;
    let littleEndianFlag = null;

    function scanEntryChildren(cStart, cEnd, depth) {
      if (depth > 2 || cStart + 8 > cEnd) return;
      const children = iterateBoxes(bytes, view, cStart, cEnd);
      for (let i = 0; i < children.length; i++) {
        const ch = children[i];
        if (ch.type === 'esds') {
          esds = parseEsds(bytes, ch.dataStart, ch.end);
          if (esds && esds.asc) description = esds.asc;
        } else if (ch.type === 'wave') {
          // QuickTime often wraps esds/enda inside a 'wave' atom
          scanEntryChildren(ch.dataStart, ch.end, depth + 1);
        } else if (ch.type === 'enda' && ch.dataStart + 2 <= ch.end) {
          littleEndianFlag = view.getUint16(ch.dataStart, false) === 1;
        } else if (ch.type === 'dOps') {
          dops = bytes.slice(ch.dataStart, ch.end);
        } else if (ch.type === 'dfLa' && ch.dataStart + 4 < ch.end) {
          // FullBox header (4 bytes) + FLAC metadata blocks; WebCodecs expects "fLaC" + metadata blocks
          const metaPayload = bytes.subarray(ch.dataStart + 4, ch.end);
          const flacDesc = new Uint8Array(4 + metaPayload.byteLength);
          flacDesc[0] = 0x66; // 'f'
          flacDesc[1] = 0x4c; // 'L'
          flacDesc[2] = 0x61; // 'a'
          flacDesc[3] = 0x43; // 'C'
          flacDesc.set(metaPayload, 4);
          dfla = flacDesc;
        } else if (ch.type === 'alac' && ch.dataStart + 4 < ch.end) {
          alacCookie = bytes.slice(ch.dataStart + 4, ch.end);
        }
      }
    }

    scanEntryChildren(childStart, entryEnd, 0);

    if (esds) {
      if (esds.ascSampleRate > 0 && (fourcc === 'mp4a' || !sampleRate || sampleRate < 1000)) {
        sampleRate = esds.ascSampleRate;
      }
      if (esds.ascChannels > 0) {
        channelCount = esds.ascChannels;
      }
    }

    if (fourcc === 'Opus' && dops) {
      description = buildOpusHeadFromDOps(dops);
    } else if (fourcc === 'fLaC' && dfla) {
      description = dfla;
    } else if (fourcc === 'alac' && alacCookie) {
      description = alacCookie;
    }

    return {
      fourcc,
      channelCount: Math.max(1, channelCount || 2),
      sampleSize: Math.max(8, sampleSize || 16),
      sampleRate: Math.round(sampleRate || 48000),
      bytesPerFrame,
      lpcmFlags,
      littleEndianFlag,
      esds,
      dops,
      description,
    };
  }

  function parseMdhd(bytes, view, box) {
    if (box.dataStart + 4 > box.end) return { timescale: 0, duration: 0, durationSec: 0 };
    const version = bytes[box.dataStart];
    let timescale = 0;
    let duration = 0;
    if (version === 0 && box.dataStart + 20 <= box.end) {
      timescale = view.getUint32(box.dataStart + 12, false);
      duration = view.getUint32(box.dataStart + 16, false);
      if (duration === 0xffffffff) duration = 0;
    } else if (version === 1 && box.dataStart + 32 <= box.end) {
      timescale = view.getUint32(box.dataStart + 20, false);
      duration = readUint64(view, box.dataStart + 24);
      if (!Number.isFinite(duration) || duration > 1e15) duration = 0;
    }
    const durationSec = timescale > 0 && duration > 0 ? duration / timescale : 0;
    return { timescale, duration, durationSec };
  }

  function parseStts(view, box) {
    if (box.dataStart + 8 > box.end) return { counts: new Uint32Array(0), deltas: new Uint32Array(0) };
    const entryCount = view.getUint32(box.dataStart + 4, false);
    const maxEntries = Math.floor((box.end - (box.dataStart + 8)) / 8);
    const n = Math.min(entryCount, maxEntries);
    const counts = new Uint32Array(n);
    const deltas = new Uint32Array(n);
    let p = box.dataStart + 8;
    for (let i = 0; i < n; i++) {
      counts[i] = view.getUint32(p, false);
      deltas[i] = view.getUint32(p + 4, false);
      p += 8;
    }
    return { counts, deltas };
  }

  function parseStsc(view, box) {
    if (box.dataStart + 8 > box.end) {
      return {
        firstChunk: new Uint32Array(0),
        samplesPerChunk: new Uint32Array(0),
        sampleDescIdx: new Uint32Array(0),
      };
    }
    const entryCount = view.getUint32(box.dataStart + 4, false);
    const maxEntries = Math.floor((box.end - (box.dataStart + 8)) / 12);
    const n = Math.min(entryCount, maxEntries);
    const firstChunk = new Uint32Array(n);
    const samplesPerChunk = new Uint32Array(n);
    const sampleDescIdx = new Uint32Array(n);
    let p = box.dataStart + 8;
    for (let i = 0; i < n; i++) {
      firstChunk[i] = view.getUint32(p, false);
      samplesPerChunk[i] = view.getUint32(p + 4, false);
      sampleDescIdx[i] = view.getUint32(p + 8, false);
      p += 12;
    }
    return { firstChunk, samplesPerChunk, sampleDescIdx };
  }

  function parseStsz(view, box) {
    if (box.dataStart + 12 > box.end) {
      return { uniformSize: 0, sampleCount: 0, sizes: null };
    }
    const uniformSize = view.getUint32(box.dataStart + 4, false);
    const sampleCount = view.getUint32(box.dataStart + 8, false);
    if (uniformSize > 0) {
      return { uniformSize, sampleCount, sizes: null };
    }
    const maxEntries = Math.floor((box.end - (box.dataStart + 12)) / 4);
    const n = Math.min(sampleCount, maxEntries);
    const sizes = new Uint32Array(n);
    let p = box.dataStart + 12;
    for (let i = 0; i < n; i++) {
      sizes[i] = view.getUint32(p, false);
      p += 4;
    }
    return { uniformSize: 0, sampleCount: n, sizes };
  }

  function parseChunkOffsets(view, box, is64) {
    if (box.dataStart + 8 > box.end) return new Float64Array(0);
    const entryCount = view.getUint32(box.dataStart + 4, false);
    const stride = is64 ? 8 : 4;
    const maxEntries = Math.floor((box.end - (box.dataStart + 8)) / stride);
    const n = Math.min(entryCount, maxEntries);
    const offsets = new Float64Array(n);
    let p = box.dataStart + 8;
    for (let i = 0; i < n; i++) {
      offsets[i] = is64 ? readUint64(view, p) : view.getUint32(p, false);
      p += stride;
    }
    return offsets;
  }

  function parseTkhdTrackId(bytes, view, box) {
    if (!box || box.dataStart + 16 > box.end) return 0;
    const version = bytes[box.dataStart];
    if (version === 1) {
      if (box.dataStart + 24 > box.end) return 0;
      return view.getUint32(box.dataStart + 20, false);
    }
    return view.getUint32(box.dataStart + 12, false);
  }

  function parseMvexTrex(bytes, view, mvexBox) {
    const map = new Map();
    if (!mvexBox) return map;
    const children = iterateBoxes(bytes, view, mvexBox.dataStart, mvexBox.end);
    for (let i = 0; i < children.length; i++) {
      const ch = children[i];
      if (ch.type !== 'trex' || ch.dataStart + 24 > ch.end) continue;
      const trackId = view.getUint32(ch.dataStart + 4, false);
      const defaultSampleDescIdx = view.getUint32(ch.dataStart + 8, false);
      const defaultSampleDuration = view.getUint32(ch.dataStart + 12, false);
      const defaultSampleSize = view.getUint32(ch.dataStart + 16, false);
      const defaultSampleFlags = view.getUint32(ch.dataStart + 20, false);
      if (trackId > 0) {
        map.set(trackId, {
          trackId,
          defaultSampleDescIdx,
          defaultSampleDuration,
          defaultSampleSize,
          defaultSampleFlags,
        });
      }
    }
    return map;
  }

  function parseTmcdTrack(bytes, view, stblChildren) {
    const stsdBox = findFirstBox(stblChildren, 'stsd');
    const stcoBox = findFirstBox(stblChildren, 'stco');
    const co64Box = findFirstBox(stblChildren, 'co64');
    if (!stsdBox || (!stcoBox && !co64Box)) return null;
    if (stsdBox.dataStart + 8 > stsdBox.end) return null;
    const entryCount = view.getUint32(stsdBox.dataStart + 4, false);
    if (entryCount < 1) return null;

    const entryStart = stsdBox.dataStart + 8;
    if (entryStart + 33 > stsdBox.end) return null;
    const entrySize = view.getUint32(entryStart, false);
    if (entrySize < 33 || entryStart + entrySize > stsdBox.end) return null;

    const fourcc = readFourCC(view, entryStart + 4);
    if (fourcc !== 'tmcd') return null;

    const flags = view.getUint32(entryStart + 20, false);
    const timescale = view.getUint32(entryStart + 24, false);
    const frameDuration = view.getUint32(entryStart + 28, false);
    const numberOfFrames = view.getUint8(entryStart + 32);
    const dropFrame = Boolean(flags & 0x01);

    const chunkOffsets = co64Box
      ? parseChunkOffsets(view, co64Box, true)
      : parseChunkOffsets(view, stcoBox, false);
    if (chunkOffsets.length === 0) return null;

    return {
      flags,
      dropFrame,
      timescale,
      frameDuration,
      numberOfFrames,
      sampleOffset: chunkOffsets[0],
    };
  }

  function formatSmpteFallback(frame, fps, dropFrame) {
    if (Cutmark.utils && typeof Cutmark.utils.formatSmpteTimecode === 'function') {
      return Cutmark.utils.formatSmpteTimecode(frame, fps, { dropFrame });
    }
    const fpsNum = Number(fps) > 0 ? Number(fps) : 30;
    const is2997 = Math.abs(fpsNum - 29.97) < 0.015 || Math.abs(fpsNum - 30000 / 1001) < 0.015;
    const is5994 = Math.abs(fpsNum - 59.94) < 0.015 || Math.abs(fpsNum - 60000 / 1001) < 0.015;
    const nominalFps = is2997 ? 30 : is5994 ? 60 : Math.max(1, Math.round(fpsNum));
    const dropFrames = is2997 ? 2 : is5994 ? 4 : 0;
    const f = Math.max(0, Math.round(frame || 0));
    const pad2 = (n) => String(n).padStart(2, '0');
    if (dropFrame && dropFrames > 0) {
      const framesPer10Min = nominalFps * 600 - dropFrames * 9;
      const framesPerMin = nominalFps * 60 - dropFrames;
      const framesPer24Hr = framesPer10Min * 144;
      const f24 = f % framesPer24Hr;
      const d = Math.floor(f24 / framesPer10Min);
      const m = f24 % framesPer10Min;
      const extraDrops = m < dropFrames ? 0 : Math.floor((m - dropFrames) / framesPerMin);
      const adjusted = f24 + dropFrames * 9 * d + dropFrames * extraDrops;
      const remFrames = adjusted % nominalFps;
      const totalSec = Math.floor(adjusted / nominalFps);
      const secs = totalSec % 60;
      const mins = Math.floor(totalSec / 60) % 60;
      const hrs = Math.floor(totalSec / 3600) % 24;
      return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)};${pad2(remFrames)}`;
    }
    const totalSec = Math.floor(f / nominalFps);
    const hrs = Math.floor(totalSec / 3600) % 24;
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const remFrames = f % nominalFps;
    return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}:${pad2(remFrames)}`;
  }

  function snapBroadcastFps(rawRate, isDropFrame, numberOfFrames) {
    const rate = Number(rawRate);
    const validRate = Number.isFinite(rate) && rate > 0 ? rate : 0;
    if (validRate > 0 && Math.abs(validRate - 23.976) < 0.02) return 23.976;
    if (
      (validRate > 0 && Math.abs(validRate - 29.97) < 0.02) ||
      (isDropFrame && (numberOfFrames === 30 || (validRate > 0 && Math.abs(validRate - 30) < 0.02)))
    ) {
      return 29.97;
    }
    if (
      (validRate > 0 && Math.abs(validRate - 59.94) < 0.02) ||
      (isDropFrame && (numberOfFrames === 60 || (validRate > 0 && Math.abs(validRate - 60) < 0.02)))
    ) {
      return 59.94;
    }
    if (validRate >= 1 && validRate <= 240) {
      const rounded = Math.round(validRate);
      if (Math.abs(validRate - rounded) < 0.02) return rounded;
      return Number(validRate.toFixed(3));
    }
    return null;
  }

  async function resolveEmbeddedTimecode(file, tmcd, isAborted, fallbackVideoFps) {
    if (!tmcd || !file || !Number.isFinite(tmcd.sampleOffset)) return null;
    if ((tmcd.flags & 0x08) !== 0) return null;
    if (tmcd.sampleOffset < 0 || tmcd.sampleOffset + 4 > file.size) return null;
    const sampleBytes = await readSlice(file, tmcd.sampleOffset, tmcd.sampleOffset + 4);
    if (isAborted && isAborted()) return null;
    if (sampleBytes.byteLength < 4) return null;

    const sv = new DataView(sampleBytes.buffer, sampleBytes.byteOffset, sampleBytes.byteLength);
    const isSigned = (tmcd.flags & 0x04) !== 0;
    const startTcFrames = isSigned ? sv.getInt32(0, false) : sv.getUint32(0, false);
    if (startTcFrames < 0) return null;
    const isDropFrame = Boolean(tmcd.dropFrame);
    if (startTcFrames === 0 && !isDropFrame) return null;

    const hasTmcdTiming = tmcd.timescale > 0 && tmcd.frameDuration > 0;
    const rawRate = hasTmcdTiming
      ? tmcd.timescale / tmcd.frameDuration
      : tmcd.numberOfFrames || 0;
    let trackFps = snapBroadcastFps(rawRate, isDropFrame, tmcd.numberOfFrames);
    if (Number.isFinite(fallbackVideoFps) && fallbackVideoFps > 0) {
      if (!trackFps || Math.abs(fallbackVideoFps - trackFps) < 0.15) {
        trackFps =
          snapBroadcastFps(fallbackVideoFps, isDropFrame, tmcd.numberOfFrames) ||
          fallbackVideoFps;
      }
    }

    const startTc = formatSmpteFallback(
      startTcFrames,
      trackFps || (isDropFrame ? 29.97 : 30),
      isDropFrame,
    );
    return {
      startTc,
      startTcFrames,
      dropFrame: isDropFrame,
      trackFps,
    };
  }

  function parseMoovInfo(moovBytes) {
    const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);
    const moovChildren = iterateBoxes(moovBytes, view, 0, moovBytes.byteLength);
    const mvexBox = findFirstBox(moovChildren, 'mvex');
    const trexMap = parseMvexTrex(moovBytes, view, mvexBox);

    let sawAudioTrack = false;
    const audioTracks = [];
    let tmcd = null;
    const videoCandidates = [];

    for (let i = 0; i < moovChildren.length; i++) {
      const trak = moovChildren[i];
      if (trak.type !== 'trak') continue;

      const trakChildren = iterateBoxes(moovBytes, view, trak.dataStart, trak.end);
      const tkhdBox = findFirstBox(trakChildren, 'tkhd');
      const trackId = parseTkhdTrackId(moovBytes, view, tkhdBox);

      const mdia = findFirstBox(trakChildren, 'mdia');
      if (!mdia) continue;

      const mdiaChildren = iterateBoxes(moovBytes, view, mdia.dataStart, mdia.end);
      const hdlr = findFirstBox(mdiaChildren, 'hdlr');
      if (!hdlr || hdlr.dataStart + 12 > hdlr.end) continue;

      const handlerType = readFourCC(view, hdlr.dataStart + 8);
      const mdhdBox = findFirstBox(mdiaChildren, 'mdhd');
      const minf = findFirstBox(mdiaChildren, 'minf');
      if (!minf) continue;

      const minfChildren = iterateBoxes(moovBytes, view, minf.dataStart, minf.end);
      const stbl = findFirstBox(minfChildren, 'stbl');
      if (!stbl) continue;
      const stblChildren = iterateBoxes(moovBytes, view, stbl.dataStart, stbl.end);

      if (handlerType === 'tmcd') {
        if (!tmcd) {
          tmcd = parseTmcdTrack(moovBytes, view, stblChildren);
        }
        continue;
      }

      if (handlerType === 'vide') {
        if (mdhdBox) {
          const vMdhd = parseMdhd(moovBytes, view, mdhdBox);
          if (vMdhd.timescale > 0) {
            const vSttsBox = findFirstBox(stblChildren, 'stts');
            const vStts = vSttsBox ? parseStts(view, vSttsBox) : null;
            let totalSamples = 0;
            let totalTicks = 0;
            if (vStts && vStts.counts.length > 0) {
              for (let k = 0; k < vStts.counts.length; k++) {
                const cnt = vStts.counts[k];
                const delta = vStts.deltas[k];
                if (cnt > 0 && delta > 0) {
                  totalSamples += cnt;
                  totalTicks += cnt * delta;
                }
              }
            }
            let rawVideoFps = 0;
            let fromTrex = false;
            if (totalSamples > 0 && totalTicks > 0) {
              rawVideoFps = (vMdhd.timescale * totalSamples) / totalTicks;
            } else if (trackId > 0 && trexMap && trexMap.has(trackId)) {
              const vTrex = trexMap.get(trackId);
              if (vTrex && vTrex.defaultSampleDuration > 0) {
                rawVideoFps = vMdhd.timescale / vTrex.defaultSampleDuration;
                fromTrex = true;
              }
            }
            if (rawVideoFps > 0) {
              const snapped = snapBroadcastFps(rawVideoFps, false, 0);
              if (Number.isFinite(snapped) && snapped >= 1 && snapped <= 240) {
                videoCandidates.push({
                  fps: snapped,
                  sampleCount: totalSamples,
                  fromTrex,
                });
              }
            }
          }
        }
        continue;
      }

      if (handlerType !== 'soun') continue;
      sawAudioTrack = true;

      const stsdBox = findFirstBox(stblChildren, 'stsd');
      const sttsBox = findFirstBox(stblChildren, 'stts');
      const stscBox = findFirstBox(stblChildren, 'stsc');
      const stszBox = findFirstBox(stblChildren, 'stsz');
      const stcoBox = findFirstBox(stblChildren, 'stco');
      const co64Box = findFirstBox(stblChildren, 'co64');

      if (!stsdBox) continue;

      const stsd = parseStsd(moovBytes, view, stsdBox);
      if (!stsd) continue;

      const mdhd = mdhdBox ? parseMdhd(moovBytes, view, mdhdBox) : { timescale: 0, duration: 0, durationSec: 0 };
      const stts = sttsBox ? parseStts(view, sttsBox) : { counts: new Uint32Array(0), deltas: new Uint32Array(0) };
      const stsc = stscBox
        ? parseStsc(view, stscBox)
        : {
            firstChunk: new Uint32Array(0),
            samplesPerChunk: new Uint32Array(0),
            sampleDescIdx: new Uint32Array(0),
          };
      const stsz = stszBox
        ? parseStsz(view, stszBox)
        : { uniformSize: 0, sampleCount: 0, sizes: null };
      const chunkOffsets = co64Box
        ? parseChunkOffsets(view, co64Box, true)
        : stcoBox
          ? parseChunkOffsets(view, stcoBox, false)
          : new Float64Array(0);

      const timescale = mdhd.timescale || stsd.sampleRate || 48000;
      const isPcm = PCM_FOURCCS.has(stsd.fourcc);
      const pcmFormat = isPcm ? resolvePcmFormat(stsd) : null;
      const pcmFrameBytes = pcmFormat ? pcmFormat.frameBytes : 0;
      const effectiveUniformSize =
        isPcm && stsz.uniformSize === 1 && pcmFrameBytes > 1 ? pcmFrameBytes : stsz.uniformSize;

      const chunkCount = chunkOffsets.length;
      const chunkByteSizes = new Uint32Array(chunkCount);
      const chunkSampleCounts = new Uint32Array(chunkCount);
      const chunkFirstSample = new Uint32Array(chunkCount);
      const chunkStartTicks = new Float64Array(chunkCount);
      const chunkDurTicks = new Float64Array(chunkCount);

      let stscIdx = 0;
      let sampleIdx = 0;
      let sttsIdx = 0;
      let sttsRem = stts.counts.length > 0 ? stts.counts[0] : 0;
      let curTick = 0;
      let totalAudioBytes = 0;

      function advanceTicks(countSamples) {
        let left = countSamples;
        let ticks = 0;
        while (left > 0 && sttsIdx < stts.counts.length) {
          if (sttsRem <= 0) {
            sttsIdx += 1;
            if (sttsIdx >= stts.counts.length) break;
            sttsRem = stts.counts[sttsIdx];
            continue;
          }
          const take = left < sttsRem ? left : sttsRem;
          ticks += take * stts.deltas[sttsIdx];
          sttsRem -= take;
          left -= take;
        }
        return ticks;
      }

      if (chunkCount > 0 && stsc.firstChunk.length > 0) {
        for (let c = 0; c < chunkCount; c++) {
          const chunkNum = c + 1;
          while (stscIdx + 1 < stsc.firstChunk.length && stsc.firstChunk[stscIdx + 1] <= chunkNum) {
            stscIdx += 1;
          }
          let samplesInChunk = stsc.samplesPerChunk[stscIdx];
          if (stsz.sampleCount > 0 && sampleIdx + samplesInChunk > stsz.sampleCount) {
            samplesInChunk = Math.max(0, stsz.sampleCount - sampleIdx);
          }

          chunkFirstSample[c] = sampleIdx;
          chunkSampleCounts[c] = samplesInChunk;
          chunkStartTicks[c] = curTick;

          const dt = advanceTicks(samplesInChunk);
          chunkDurTicks[c] = dt;
          curTick += dt;

          let byteSize = 0;
          if (effectiveUniformSize > 0) {
            byteSize = samplesInChunk * effectiveUniformSize;
          } else if (stsz.sizes) {
            const endIdx = Math.min(stsz.sizes.length, sampleIdx + samplesInChunk);
            for (let s = sampleIdx; s < endIdx; s++) {
              byteSize += stsz.sizes[s];
            }
          }
          chunkByteSizes[c] = byteSize;
          totalAudioBytes += byteSize;
          sampleIdx += samplesInChunk;
        }
      }

      const totalTrackDurSec = timescale > 0 && curTick > 0 ? curTick / timescale : 0;

      audioTracks.push({
        sawAudioTrack: true,
        trackIndex: audioTracks.length,
        trackId,
        supported: isSupportedAudioFourcc(stsd.fourcc),
        stsd,
        mdhd,
        timescale,
        stts,
        stsz: {
          uniformSize: effectiveUniformSize,
          sampleCount: stsz.sampleCount,
          sizes: stsz.sizes,
        },
        isPcm,
        pcmFrameBytes,
        chunkCount: stsc.firstChunk.length > 0 ? chunkCount : 0,
        chunkOffsets,
        chunkByteSizes,
        chunkSampleCounts,
        chunkFirstSample,
        chunkStartTicks,
        chunkDurTicks,
        totalAudioBytes,
        totalTrackDurSec,
      });
    }

    // Select the primary video track FPS, avoiding 1-frame cover-art / poster tracks
    let videoFps = null;
    const validVideoCandidates = videoCandidates.filter(
      (c) => c && Number.isFinite(c.fps) && c.fps >= 1 && c.fps <= 240,
    );
    const multiSampleCandidates = validVideoCandidates.filter((c) => c.sampleCount > 1);
    if (multiSampleCandidates.length > 0) {
      let best = multiSampleCandidates[0];
      for (let i = 1; i < multiSampleCandidates.length; i++) {
        if (multiSampleCandidates[i].sampleCount > best.sampleCount) {
          best = multiSampleCandidates[i];
        }
      }
      videoFps = best.fps;
    } else if (validVideoCandidates.length > 0) {
      const eligible = validVideoCandidates.filter((c) => {
        if (c.fromTrex) return c.fps >= 5;
        if (c.sampleCount <= 1 && c.fps <= 2) return false;
        return true;
      });
      if (eligible.length > 0) {
        const trexCandidate = eligible.find((c) => c.fromTrex);
        videoFps = (trexCandidate || eligible[0]).fps;
      }
    }

    // Prioritize supported codecs (PCM & WebCodecs) ahead of unsupported codecs like ac-3 / ec-3
    audioTracks.sort((a, b) => {
      if (a.supported !== b.supported) return a.supported ? -1 : 1;
      const aHasSamples = a.chunkCount > 0 && a.totalAudioBytes > 0 ? 1 : 0;
      const bHasSamples = b.chunkCount > 0 && b.totalAudioBytes > 0 ? 1 : 0;
      if (aHasSamples !== bHasSamples) return bHasSamples - aHasSamples;
      return a.trackIndex - b.trackIndex;
    });

    return {
      sawAudioTrack,
      audioTracks,
      trexMap,
      tmcd,
      videoFps,
    };
  }

  function parseMoovAudioTrack(moovBytes) {
    const info = parseMoovInfo(moovBytes);
    for (let i = 0; i < info.audioTracks.length; i++) {
      const t = info.audioTracks[i];
      if (t.chunkCount > 0) return t;
    }
    if (info.audioTracks.length > 0) return info.audioTracks[0];
    return { sawAudioTrack: info.sawAudioTrack };
  }

  async function populateFragmentedAudioTracks(file, tracks, trexMap, isAborted) {
    const targetById = new Map();
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (t.chunkCount === 0 && t.trackId > 0) {
        targetById.set(t.trackId, {
          track: t,
          trex: (trexMap && trexMap.get(t.trackId)) || null,
          chunkOffsets: [],
          chunkByteSizes: [],
          chunkSampleCounts: [],
          chunkFirstSample: [],
          chunkStartTicks: [],
          chunkDurTicks: [],
          sttsCounts: [],
          sttsDeltas: [],
          sampleSizes: [],
          allUniformSize: -1, // -1 unset, >=1 uniform, 0 mixed
          sampleCapHit: false,
          totalSamples: 0,
          totalAudioBytes: 0,
          curTick: 0,
        });
      }
    }
    if (targetById.size === 0) return;

    function pushStts(acc, count, delta) {
      if (count <= 0) return;
      const len = acc.sttsDeltas.length;
      if (len > 0 && acc.sttsDeltas[len - 1] === delta) {
        acc.sttsCounts[len - 1] += count;
      } else {
        acc.sttsCounts.push(count);
        acc.sttsDeltas.push(delta);
      }
    }

    let pos = 0;
    let topBoxes = 0;
    let moofCount = 0;
    let totalMoofBytes = 0;
    let moofCapHit = false;

    while (pos + 8 <= file.size && topBoxes < MAX_FRAG_TOP_BOXES) {
      if (isAborted()) throw new Error('Waveform decode aborted');

      const hdrRead = Math.min(16, file.size - pos);
      const hdrBytes = await readSlice(file, pos, pos + hdrRead);
      if (hdrBytes.byteLength < 8) break;

      const hdrView = new DataView(hdrBytes.buffer, hdrBytes.byteOffset, hdrBytes.byteLength);
      const size32 = hdrView.getUint32(0, false);
      const type = readFourCC(hdrView, 4);

      let boxSize;
      let hdrSize;
      if (size32 === 1) {
        if (hdrBytes.byteLength < 16) break;
        boxSize = readUint64(hdrView, 8);
        hdrSize = 16;
        if (!Number.isFinite(boxSize) || boxSize < 16) break;
      } else if (size32 === 0) {
        boxSize = file.size - pos;
        hdrSize = 8;
        if (boxSize < 8) break;
      } else {
        if (size32 < 8) break;
        boxSize = size32;
        hdrSize = 8;
      }

      if (pos + boxSize > file.size || pos + boxSize <= pos) break;

      if (type === 'moof') {
        if (moofCount >= MAX_MOOF_COUNT) {
          moofCapHit = true;
          break;
        }
        const moofOffset = pos;
        if (boxSize <= MAX_SINGLE_MOOF_BYTES && totalMoofBytes + boxSize <= MAX_TOTAL_MOOF_BYTES) {
          moofCount += 1;
          totalMoofBytes += boxSize;
          const moofBytes = await readSlice(file, pos + hdrSize, pos + boxSize);
          if (isAborted()) throw new Error('Waveform decode aborted');

          const mView = new DataView(moofBytes.buffer, moofBytes.byteOffset, moofBytes.byteLength);
          const moofChildren = iterateBoxes(moofBytes, mView, 0, moofBytes.byteLength);
          let prevTrafEnd = moofOffset;

          for (let ci = 0; ci < moofChildren.length; ci++) {
            const traf = moofChildren[ci];
            if (traf.type !== 'traf') continue;

            const trafChildren = iterateBoxes(moofBytes, mView, traf.dataStart, traf.end);
            const tfhdBox = findFirstBox(trafChildren, 'tfhd');
            if (!tfhdBox || tfhdBox.dataStart + 8 > tfhdBox.end) continue;

            const tfhdFlags =
              (moofBytes[tfhdBox.dataStart + 1] << 16) |
              (moofBytes[tfhdBox.dataStart + 2] << 8) |
              moofBytes[tfhdBox.dataStart + 3];
            const trafTrackId = mView.getUint32(tfhdBox.dataStart + 4, false);
            const acc = targetById.get(trafTrackId) || null;
            const trex = acc ? acc.trex : (trexMap && trexMap.get(trafTrackId)) || null;

            let p = tfhdBox.dataStart + 8;
            const hasBaseDataOffset = Boolean(tfhdFlags & 0x000001);
            const defaultBaseIsMoof = Boolean(tfhdFlags & 0x020000);
            let baseDataOffset = defaultBaseIsMoof ? moofOffset : prevTrafEnd;
            if (hasBaseDataOffset) {
              if (p + 8 > tfhdBox.end) continue;
              baseDataOffset = readUint64(mView, p);
              p += 8;
            }
            if (tfhdFlags & 0x000002) p += 4; // sample_description_index
            let defaultDur = trex ? trex.defaultSampleDuration : 0;
            if (tfhdFlags & 0x000008) {
              if (p + 4 > tfhdBox.end) continue;
              defaultDur = mView.getUint32(p, false);
              p += 4;
            }
            let defaultSize = trex ? trex.defaultSampleSize : 0;
            if (tfhdFlags & 0x000010) {
              if (p + 4 > tfhdBox.end) continue;
              defaultSize = mView.getUint32(p, false);
              p += 4;
            }

            if (acc) {
              const tfdtBox = findFirstBox(trafChildren, 'tfdt');
              if (tfdtBox && tfdtBox.dataStart + 8 <= tfdtBox.end) {
                const tfdtVer = moofBytes[tfdtBox.dataStart];
                if (tfdtVer === 1 && tfdtBox.dataStart + 12 <= tfdtBox.end) {
                  const decodeTime = readUint64(mView, tfdtBox.dataStart + 4);
                  if (Number.isFinite(decodeTime)) acc.curTick = decodeTime;
                } else if (tfdtVer === 0) {
                  acc.curTick = mView.getUint32(tfdtBox.dataStart + 4, false);
                }
              }
            }

            let runCursor = baseDataOffset;
            let trafDataEnd = baseDataOffset;
            let sawTrafData = false;

            for (let ti = 0; ti < trafChildren.length; ti++) {
              const trun = trafChildren[ti];
              if (trun.type !== 'trun' || trun.dataStart + 8 > trun.end) continue;

              const trunFlags =
                (moofBytes[trun.dataStart + 1] << 16) |
                (moofBytes[trun.dataStart + 2] << 8) |
                moofBytes[trun.dataStart + 3];
              const sampleCount = mView.getUint32(trun.dataStart + 4, false);
              if (sampleCount === 0) continue;

              let tp = trun.dataStart + 8;
              let runOffset = runCursor;
              if (trunFlags & 0x000001) {
                if (tp + 4 > trun.end) continue;
                const dataOffset = mView.getInt32(tp, false);
                runOffset = baseDataOffset + dataOffset;
                tp += 4;
              }
              if (trunFlags & 0x000004) tp += 4; // first_sample_flags

              const hasDur = Boolean(trunFlags & 0x000100);
              const hasSize = Boolean(trunFlags & 0x000200);
              const hasFlags = Boolean(trunFlags & 0x000400);
              const hasCto = Boolean(trunFlags & 0x000800);
              const entryBytes =
                (hasDur ? 4 : 0) + (hasSize ? 4 : 0) + (hasFlags ? 4 : 0) + (hasCto ? 4 : 0);

              if (!acc) {
                // Non-audio traf: still advance runCursor / prevTrafEnd per ISO 14496-12
                let nonAudioBytes = 0;
                if (entryBytes === 0) {
                  const maxFileSamples =
                    defaultSize > 0 ? Math.ceil(file.size / defaultSize) : MAX_FMP4_SAMPLES;
                  const boundedSamples = Math.min(sampleCount, maxFileSamples, MAX_FMP4_SAMPLES);
                  nonAudioBytes = boundedSamples * defaultSize;
                } else {
                  const avail = Math.max(0, trun.end - tp);
                  const boundedSamples = Math.min(
                    sampleCount,
                    Math.floor(avail / entryBytes),
                    MAX_FMP4_SAMPLES,
                  );
                  if (hasSize) {
                    const sizeOff = hasDur ? 4 : 0;
                    for (let s = 0; s < boundedSamples; s++) {
                      nonAudioBytes += mView.getUint32(tp + sizeOff, false);
                      tp += entryBytes;
                    }
                  } else {
                    nonAudioBytes = boundedSamples * defaultSize;
                  }
                }
                if (nonAudioBytes > 0 && Number.isFinite(runOffset)) {
                  runCursor = runOffset + nonAudioBytes;
                  trafDataEnd = runCursor;
                  sawTrafData = true;
                }
                continue;
              }

              const track = acc.track;
              const fallbackDur =
                defaultDur > 0 ? defaultDur : track.isPcm ? 1 : 1024;
              const fallbackSize =
                defaultSize > 0
                  ? defaultSize
                  : track.isPcm && track.pcmFrameBytes > 0
                    ? track.pcmFrameBytes
                    : 0;
              const remainingTrackSamples = Math.max(0, MAX_FMP4_SAMPLES - acc.totalSamples);

              const firstSample = acc.totalSamples;
              const startTick = acc.curTick;
              let chunkBytes = 0;
              let runBytes = 0;
              let chunkDur = 0;
              let parsedSamples = 0;

              if (entryBytes === 0) {
                const effSz =
                  track.isPcm && fallbackSize === 1 && track.pcmFrameBytes > 1
                    ? track.pcmFrameBytes
                    : fallbackSize;
                const isUniformPcmRun =
                  !acc.sampleCapHit &&
                  track.isPcm &&
                  effSz > 0 &&
                  (acc.allUniformSize === -1 || acc.allUniformSize === effSz);
                const maxFileSamples =
                  effSz > 0 ? Math.ceil(file.size / effSz) : MAX_FMP4_SAMPLES;
                const boundedRunSamples = isUniformPcmRun
                  ? Math.min(sampleCount, maxFileSamples)
                  : Math.min(sampleCount, maxFileSamples, MAX_FMP4_SAMPLES);
                runBytes = boundedRunSamples * effSz;
                if (acc.sampleCapHit) {
                  parsedSamples = 0;
                } else {
                  const needsBackfill = acc.allUniformSize > 0 && acc.allUniformSize !== effSz;
                  if (needsBackfill && acc.totalSamples + boundedRunSamples > MAX_FMP4_SAMPLES) {
                    acc.sampleCapHit = true;
                    parsedSamples = 0;
                  } else {
                    parsedSamples = isUniformPcmRun
                      ? boundedRunSamples
                      : Math.min(boundedRunSamples, remainingTrackSamples);
                  }
                }
                chunkBytes = parsedSamples * effSz;
                chunkDur = parsedSamples * fallbackDur;

                if (parsedSamples > 0 && chunkBytes > 0 && runOffset >= 0 && runOffset < file.size) {
                  if (acc.allUniformSize === -1) {
                    acc.allUniformSize = effSz;
                  } else if (acc.allUniformSize !== effSz) {
                    if (acc.allUniformSize > 0) {
                      if (acc.totalSamples + parsedSamples > MAX_FMP4_SAMPLES) {
                        acc.sampleCapHit = true;
                        parsedSamples = 0;
                        chunkBytes = 0;
                        chunkDur = 0;
                      } else {
                        const prev = acc.allUniformSize;
                        for (let k = 0; k < acc.totalSamples; k++) acc.sampleSizes.push(prev);
                        acc.allUniformSize = 0;
                      }
                    } else {
                      acc.allUniformSize = 0;
                    }
                  }
                  if (parsedSamples > 0) {
                    pushStts(acc, parsedSamples, fallbackDur);
                    if (acc.allUniformSize === 0) {
                      for (let s = 0; s < parsedSamples; s++) acc.sampleSizes.push(effSz);
                    }
                  }
                }
              } else {
                const avail = Math.max(0, trun.end - tp);
                const boundedRunSamples = Math.min(
                  sampleCount,
                  Math.floor(avail / entryBytes),
                  MAX_FMP4_SAMPLES,
                );
                if (
                  acc.sampleCapHit ||
                  (acc.allUniformSize > 0 && acc.totalSamples + boundedRunSamples > MAX_FMP4_SAMPLES)
                ) {
                  acc.sampleCapHit = true;
                  parsedSamples = 0;
                } else {
                  parsedSamples = Math.min(boundedRunSamples, remainingTrackSamples);
                }
                const runSizes = parsedSamples > 0 ? new Uint32Array(parsedSamples) : null;
                const runDurs = parsedSamples > 0 ? new Uint32Array(parsedSamples) : null;

                for (let s = 0; s < boundedRunSamples; s++) {
                  let sDur = fallbackDur;
                  let sSize = fallbackSize;
                  if (hasDur) {
                    sDur = mView.getUint32(tp, false);
                    tp += 4;
                  }
                  if (hasSize) {
                    sSize = mView.getUint32(tp, false);
                    tp += 4;
                  }
                  if (hasFlags) tp += 4;
                  if (hasCto) tp += 4;

                  if (track.isPcm && sSize === 1 && track.pcmFrameBytes > 1) {
                    sSize = track.pcmFrameBytes;
                  }
                  if (sDur === 0) {
                    sDur =
                      track.isPcm && track.pcmFrameBytes > 0 && sSize > 0
                        ? Math.max(1, Math.round(sSize / track.pcmFrameBytes))
                        : fallbackDur;
                  }
                  runBytes += sSize;
                  if (s < parsedSamples) {
                    chunkBytes += sSize;
                    chunkDur += sDur;
                    runSizes[s] = sSize;
                    runDurs[s] = sDur;
                  }
                }

                if (parsedSamples > 0 && chunkBytes > 0 && runOffset >= 0 && runOffset < file.size) {
                  if (acc.allUniformSize > 0) {
                    if (acc.totalSamples + parsedSamples > MAX_FMP4_SAMPLES) {
                      acc.sampleCapHit = true;
                      parsedSamples = 0;
                      chunkBytes = 0;
                      chunkDur = 0;
                    } else {
                      const prev = acc.allUniformSize;
                      for (let k = 0; k < acc.totalSamples; k++) acc.sampleSizes.push(prev);
                      acc.allUniformSize = 0;
                    }
                  } else if (acc.allUniformSize === -1) {
                    acc.allUniformSize = 0;
                  }
                  if (parsedSamples > 0) {
                    for (let s = 0; s < parsedSamples; s++) {
                      acc.sampleSizes.push(runSizes[s]);
                      pushStts(acc, 1, runDurs[s]);
                    }
                  }
                }
              }

              if (runBytes > 0 && Number.isFinite(runOffset)) {
                runCursor = runOffset + runBytes;
                trafDataEnd = runCursor;
                sawTrafData = true;
              }

              if (parsedSamples > 0 && chunkBytes > 0 && runOffset >= 0 && runOffset < file.size) {
                acc.chunkOffsets.push(runOffset);
                acc.chunkByteSizes.push(chunkBytes);
                acc.chunkSampleCounts.push(parsedSamples);
                acc.chunkFirstSample.push(firstSample);
                acc.chunkStartTicks.push(startTick);
                acc.chunkDurTicks.push(chunkDur);
                acc.totalSamples += parsedSamples;
                acc.totalAudioBytes += chunkBytes;
                acc.curTick += chunkDur;
              }
            }

            if (sawTrafData) {
              prevTrafEnd = trafDataEnd;
            } else if (hasBaseDataOffset) {
              prevTrafEnd = baseDataOffset;
            }
          }
        } else if (totalMoofBytes + boxSize > MAX_TOTAL_MOOF_BYTES) {
          moofCapHit = true;
          break;
        }
      }

      pos += boxSize;
      topBoxes += 1;
    }

    if (!moofCapHit && pos + 8 <= file.size && topBoxes >= MAX_FRAG_TOP_BOXES) {
      moofCapHit = true;
    }

    targetById.forEach((acc) => {
      const track = acc.track;
      if (moofCapHit) {
        track.truncated = true;
      }
      const n = acc.chunkOffsets.length;
      if (n === 0) return;

      let originTick = acc.chunkStartTicks[0];
      let maxEndTick = acc.curTick;
      for (let i = 0; i < n; i++) {
        if (acc.chunkStartTicks[i] < originTick) originTick = acc.chunkStartTicks[i];
        const endT = acc.chunkStartTicks[i] + acc.chunkDurTicks[i];
        if (endT > maxEndTick) maxEndTick = endT;
      }
      if (!Number.isFinite(originTick) || originTick < 0) originTick = 0;

      const normStartTicks = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        normStartTicks[i] = Math.max(0, acc.chunkStartTicks[i] - originTick);
      }

      track.chunkCount = n;
      track.chunkOffsets = Float64Array.from(acc.chunkOffsets);
      track.chunkByteSizes = Uint32Array.from(acc.chunkByteSizes);
      track.chunkSampleCounts = Uint32Array.from(acc.chunkSampleCounts);
      track.chunkFirstSample = Uint32Array.from(acc.chunkFirstSample);
      track.chunkStartTicks = normStartTicks;
      track.chunkDurTicks = Float64Array.from(acc.chunkDurTicks);
      track.stts = {
        counts: Uint32Array.from(acc.sttsCounts),
        deltas: Uint32Array.from(acc.sttsDeltas),
      };
      if (acc.allUniformSize > 0) {
        track.stsz = {
          uniformSize: acc.allUniformSize,
          sampleCount: acc.totalSamples,
          sizes: null,
        };
      } else {
        track.stsz = {
          uniformSize: 0,
          sampleCount: acc.totalSamples,
          sizes: Uint32Array.from(acc.sampleSizes),
        };
      }
      const spanTicks = Math.max(0, Math.max(acc.curTick, maxEndTick) - originTick);
      track.totalAudioBytes = acc.totalAudioBytes;
      track.totalTrackDurSec =
        track.timescale > 0 && spanTicks > 0 ? spanTicks / track.timescale : 0;
      track.sampleCapHit = Boolean(acc.sampleCapHit);
    });

    return { truncated: moofCapHit };
  }

  function selectChunkIndices(track, maxBytes, targetBytes) {
    const n = track.chunkCount;
    const all = [];
    if (track.totalAudioBytes <= maxBytes || n <= 2) {
      for (let i = 0; i < n; i++) {
        if (track.chunkByteSizes[i] > 0 && track.chunkSampleCounts[i] > 0) {
          all.push(i);
        }
      }
      return all;
    }

    const avgBytes = track.totalAudioBytes / Math.max(1, n);
    const keepCount = Math.max(2, Math.min(n, Math.floor(targetBytes / Math.max(1, avgBytes))));
    const step = (n - 1) / (keepCount - 1);
    let last = -1;
    for (let k = 0; k < keepCount; k++) {
      const idx = Math.min(n - 1, Math.round(k * step));
      if (idx !== last && track.chunkByteSizes[idx] > 0 && track.chunkSampleCounts[idx] > 0) {
        all.push(idx);
        last = idx;
      }
    }
    return all;
  }

  function splitOversizedChunk(track, c, off, end) {
    const firstSample = track.chunkFirstSample[c];
    const sampleCount = track.chunkSampleCounts[c];
    const uniformSz = track.stsz && track.stsz.uniformSize > 0 ? track.stsz.uniformSize : 0;
    const sizes = track.stsz && track.stsz.sizes ? track.stsz.sizes : null;
    if (sampleCount <= 1 || (!uniformSz && (!sizes || firstSample >= sizes.length))) {
      return [{ start: off, end, chunks: [c] }];
    }

    const stts = track.stts || { counts: new Uint32Array(0), deltas: new Uint32Array(0) };
    let sttsIdx = 0;
    let sttsRem = stts.counts.length > 0 ? stts.counts[0] : 0;
    let skip = firstSample;
    while (skip > 0 && sttsIdx < stts.counts.length) {
      if (sttsRem <= 0) {
        sttsIdx += 1;
        if (sttsIdx >= stts.counts.length) break;
        sttsRem = stts.counts[sttsIdx];
        continue;
      }
      const take = skip < sttsRem ? skip : sttsRem;
      sttsRem -= take;
      skip -= take;
    }

    function nextDelta() {
      while (sttsIdx < stts.counts.length && sttsRem <= 0) {
        sttsIdx += 1;
        if (sttsIdx < stts.counts.length) sttsRem = stts.counts[sttsIdx];
      }
      if (sttsIdx < stts.counts.length) {
        sttsRem -= 1;
        return stts.deltas[sttsIdx];
      }
      return 1024;
    }

    const subBatches = [];
    let subFirstSample = firstSample;
    let subSampleCount = 0;
    let subByteStart = off;
    let subByteCur = off;
    let curTick = track.chunkStartTicks[c];
    let subStartTick = curTick;

    for (let s = 0; s < sampleCount; s++) {
      const sampleIdx = firstSample + s;
      const sSize = uniformSz > 0 ? uniformSz : sizes[sampleIdx] || 0;
      const sDelta = nextDelta();
      if (subByteCur >= end) break;

      if (subSampleCount > 0 && subByteCur - subByteStart + sSize > MAX_SLICE_BYTES) {
        const subEnd = Math.min(end, subByteCur);
        if (subEnd > subByteStart) {
          subBatches.push({
            start: subByteStart,
            end: subEnd,
            chunks: [
              {
                chunkIndex: c,
                firstSample: subFirstSample,
                sampleCount: subSampleCount,
                byteOffset: subByteStart,
                startTick: subStartTick,
              },
            ],
          });
        }
        subFirstSample = sampleIdx;
        subSampleCount = 0;
        subByteStart = subByteCur;
        subStartTick = curTick;
      }

      subSampleCount += 1;
      subByteCur += sSize;
      curTick += sDelta;
    }

    if (subSampleCount > 0) {
      const subEnd = Math.min(end, subByteCur);
      if (subEnd > subByteStart) {
        subBatches.push({
          start: subByteStart,
          end: subEnd,
          chunks: [
            {
              chunkIndex: c,
              firstSample: subFirstSample,
              sampleCount: subSampleCount,
              byteOffset: subByteStart,
              startTick: subStartTick,
            },
          ],
        });
      }
    }

    return subBatches.length > 0 ? subBatches : [{ start: off, end, chunks: [c] }];
  }

  function groupChunksIntoBatches(track, chunkIndices, fileSize) {
    const batches = [];
    let cur = null;

    for (let i = 0; i < chunkIndices.length; i++) {
      const c = chunkIndices[i];
      const off = track.chunkOffsets[c];
      const sz = track.chunkByteSizes[c];
      if (!Number.isFinite(off) || off < 0 || sz <= 0 || off >= fileSize) continue;
      const end = Math.min(fileSize, off + sz);
      if (end <= off) continue;

      if (end - off > MAX_SLICE_BYTES) {
        if (cur) {
          batches.push(cur);
          cur = null;
        }
        const split = splitOversizedChunk(track, c, off, end);
        for (let k = 0; k < split.length; k++) {
          batches.push(split[k]);
        }
        continue;
      }

      if (
        cur &&
        off >= cur.end &&
        off - cur.end <= STREAM_MERGE_GAP_BYTES &&
        end - cur.start <= STREAM_BATCH_BYTES
      ) {
        cur.end = end;
        cur.chunks.push(c);
      } else {
        if (cur) batches.push(cur);
        cur = { start: off, end, chunks: [c] };
      }
    }
    if (cur) batches.push(cur);
    return batches;
  }

  function computeBins(mdhdOrTrack, durationSec, totalTrackDurSec) {
    let mdhdDurSec = 0;
    let trackDurSec = 0;
    if (mdhdOrTrack && typeof mdhdOrTrack === 'object') {
      const m = Number.isFinite(mdhdOrTrack.mdhdDurSec)
        ? mdhdOrTrack.mdhdDurSec
        : mdhdOrTrack.mdhd && Number.isFinite(mdhdOrTrack.mdhd.durationSec)
          ? mdhdOrTrack.mdhd.durationSec
          : 0;
      mdhdDurSec = m > 0 ? m : 0;
      trackDurSec =
        Number.isFinite(mdhdOrTrack.totalTrackDurSec) && mdhdOrTrack.totalTrackDurSec > 0
          ? mdhdOrTrack.totalTrackDurSec
          : 0;
    } else {
      mdhdDurSec = Number.isFinite(mdhdOrTrack) && mdhdOrTrack > 0 ? mdhdOrTrack : 0;
      trackDurSec =
        Number.isFinite(totalTrackDurSec) && totalTrackDurSec > 0 ? totalTrackDurSec : 0;
    }

    const videoDurSec = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
    const containerDur = Math.max(mdhdDurSec, trackDurSec);
    let dur = containerDur;
    if (
      videoDurSec > 0 &&
      (containerDur <= 0 || (trackDurSec <= 0 && videoDurSec > containerDur * 1.05))
    ) {
      dur = videoDurSec;
    }
    if (!(dur > 0)) dur = 1;

    const perSec =
      dur <= 300
        ? 40
        : dur <= 1800
          ? 30
          : Math.max(10, Math.floor(MAX_BINS / Math.max(1, dur)));
    const totalBins = clamp(Math.ceil(dur * perSec), 120, MAX_BINS);
    return { dur, perSec: totalBins / dur, totalBins, peaks: new Float32Array(totalBins) };
  }

  function bridgeUnsampledBins(peaks, sampledBins, maxGapBins) {
    const n = peaks.length;
    if (!sampledBins || sampledBins.length !== n) return;
    let sampledCount = 0;
    for (let i = 0; i < n; i++) {
      if (sampledBins[i]) sampledCount += 1;
    }
    if (sampledCount === 0 || sampledCount === n) return;

    const gapLimit = Math.max(
      4,
      maxGapBins || Math.ceil(n / Math.max(1, sampledCount)) * 4 + 4,
    );

    let i = 0;
    while (i < n) {
      if (sampledBins[i]) {
        i += 1;
        continue;
      }
      const gapStart = i;
      while (i < n && !sampledBins[i]) i += 1;
      const gapEnd = i - 1;
      const gapLen = gapEnd - gapStart + 1;
      if (gapLen > gapLimit) continue;

      const leftIdx = gapStart - 1;
      const rightIdx = i < n ? i : -1;
      const hasLeft = leftIdx >= 0 && sampledBins[leftIdx] === 1;
      const hasRight = rightIdx >= 0 && sampledBins[rightIdx] === 1;

      if (hasLeft && hasRight) {
        const pL = peaks[leftIdx];
        const pR = peaks[rightIdx];
        const span = rightIdx - leftIdx;
        for (let b = gapStart; b <= gapEnd; b++) {
          const t = (b - leftIdx) / span;
          peaks[b] = pL + (pR - pL) * t;
        }
      } else if (hasLeft) {
        const pL = peaks[leftIdx];
        for (let b = gapStart; b <= gapEnd; b++) peaks[b] = pL;
      } else if (hasRight) {
        const pR = peaks[rightIdx];
        for (let b = gapStart; b <= gapEnd; b++) peaks[b] = pR;
      }
    }
  }

  function normalizePeaks(peaks) {
    let globalMax = 0;
    for (let i = 0; i < peaks.length; i++) {
      if (peaks[i] > globalMax) globalMax = peaks[i];
    }
    if (globalMax > 0.001) {
      for (let i = 0; i < peaks.length; i++) {
        peaks[i] = Math.min(1, peaks[i] / globalMax);
      }
    }
    return globalMax;
  }

  function resolvePcmFormat(stsd) {
    if (!stsd) return null;
    const fourcc = stsd.fourcc;
    const channels = Math.max(1, stsd.channelCount || 1);
    let bits = stsd.sampleSize || 16;
    let isFloat = false;
    let isSigned = true;
    let isLittleEndian = true;

    let isNonInterleaved = false;
    let isHighAligned = false;

    if (fourcc === 'sowt') {
      isLittleEndian = true;
      isSigned = true;
    } else if (fourcc === 'twos') {
      isLittleEndian = false;
      isSigned = true;
    } else if (fourcc === 'raw ') {
      bits = 8;
      isSigned = false;
      isLittleEndian = true;
    } else if (fourcc === 'fl32') {
      bits = 32;
      isFloat = true;
      isLittleEndian = stsd.littleEndianFlag === true;
    } else if (fourcc === 'in24') {
      bits = 24;
      isSigned = true;
      isLittleEndian = stsd.littleEndianFlag === true;
    } else if (fourcc === 'in32') {
      bits = 32;
      isSigned = true;
      isLittleEndian = stsd.littleEndianFlag === true;
    } else if (fourcc === 'lpcm') {
      const flags = stsd.lpcmFlags || 0;
      isFloat = Boolean(flags & 1);
      isLittleEndian = !Boolean(flags & 2);
      isSigned = isFloat ? true : Boolean(flags & 4);
      isHighAligned = Boolean(flags & 0x10);
      isNonInterleaved = Boolean(flags & 0x20);
      if (stsd.littleEndianFlag !== null) isLittleEndian = stsd.littleEndianFlag;
    }

    if (isFloat && bits !== 32 && bits !== 64) {
      return null;
    }

    const bytesPerSample = Math.max(1, Math.ceil(bits / 8));
    const minFrameBytes = isNonInterleaved ? bytesPerSample : bytesPerSample * channels;
    const frameBytes =
      stsd.bytesPerFrame >= minFrameBytes ? stsd.bytesPerFrame : bytesPerSample * channels;
    const isUnpackedLpcm =
      fourcc === 'lpcm' && !((stsd.lpcmFlags || 0) & 8) && frameBytes > 0 && channels > 0;
    const rawChannelStride = isUnpackedLpcm ? Math.floor(frameBytes / channels) : bytesPerSample;
    const channelStride = rawChannelStride >= bytesPerSample ? rawChannelStride : bytesPerSample;
    const sampleByteOffset =
      channelStride > bytesPerSample && (isLittleEndian ? isHighAligned : !isHighAligned)
        ? channelStride - bytesPerSample
        : 0;

    return {
      channels,
      bits,
      bytesPerSample,
      channelStride,
      sampleByteOffset,
      frameBytes,
      isFloat,
      isSigned,
      isLittleEndian,
      isNonInterleaved,
    };
  }

  function readPcmSampleAbs(view, offset, fmt) {
    if (!view || !fmt || offset < 0) return 0;
    if (fmt.isFloat) {
      if (fmt.bits === 64) {
        if (offset + 8 > view.byteLength) return 0;
        const v = Math.abs(view.getFloat64(offset, fmt.isLittleEndian));
        return Number.isFinite(v) ? Math.min(1, v) : 0;
      }
      if (fmt.bits !== undefined && fmt.bits !== 32) return 0;
      if (offset + 4 > view.byteLength) return 0;
      const v = Math.abs(view.getFloat32(offset, fmt.isLittleEndian));
      return Number.isFinite(v) ? Math.min(1, v) : 0;
    }
    if (fmt.bytesPerSample === 1) {
      if (offset + 1 > view.byteLength) return 0;
      if (fmt.isSigned) return Math.abs(view.getInt8(offset)) / 128;
      return Math.abs(view.getUint8(offset) - 128) / 128;
    }
    if (fmt.bytesPerSample === 2) {
      if (offset + 2 > view.byteLength) return 0;
      if (fmt.isSigned) return Math.abs(view.getInt16(offset, fmt.isLittleEndian)) / 32768;
      return Math.abs(view.getUint16(offset, fmt.isLittleEndian) - 32768) / 32768;
    }
    if (fmt.bytesPerSample === 3) {
      if (offset + 3 > view.byteLength) return 0;
      const b0 = view.getUint8(offset);
      const b1 = view.getUint8(offset + 1);
      const b2 = view.getUint8(offset + 2);
      let val = fmt.isLittleEndian ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
      if (fmt.isSigned && (val & 0x800000)) val -= 0x1000000;
      return Math.abs(fmt.isSigned ? val : val - 0x800000) / 8388608;
    }
    if (fmt.bytesPerSample === 4) {
      if (offset + 4 > view.byteLength) return 0;
      if (fmt.isSigned) return Math.abs(view.getInt32(offset, fmt.isLittleEndian)) / 2147483648;
      return Math.abs(view.getUint32(offset, fmt.isLittleEndian) - 2147483648) / 2147483648;
    }
    return 0;
  }

  function scanPcmSliceIntoPeaks(view, relOff, sliceBytes, fmt, startSec, durSecSlice, dur, totalBins, peaks, sampledBins) {
    if (!fmt || fmt.frameBytes <= 0) return;
    const numFrames = Math.floor(sliceBytes / fmt.frameBytes);
    if (numFrames <= 0) return;

    const binsCovered = Math.max(1, (durSecSlice / dur) * totalBins);
    const framesPerBin = numFrames / binsCovered;
    const frameStride = Math.max(1, Math.floor(framesPerBin / 48));

    for (let f = 0; f < numFrames; f += frameStride) {
      const frameBytePos = relOff + f * fmt.frameBytes;
      if (frameBytePos + fmt.frameBytes > view.byteLength) break;

      const tSec = startSec + (f / numFrames) * durSecSlice;
      const bin = clamp(Math.floor((tSec / dur) * totalBins), 0, totalBins - 1);
      let peak = peaks[bin];

      const chStride = fmt.channelStride || fmt.bytesPerSample;
      const byteShift = fmt.sampleByteOffset || 0;
      for (let ch = 0; ch < fmt.channels; ch++) {
        const samplePos = frameBytePos + ch * chStride + byteShift;
        if (samplePos + fmt.bytesPerSample > view.byteLength) break;
        const v = readPcmSampleAbs(view, samplePos, fmt);
        if (v > peak) peak = v;
      }
      peaks[bin] = peak;
      if (sampledBins) sampledBins[bin] = 1;
    }
  }

  function buildPcmReadBatches(track, fmt, sr, fileSize, subsampled) {
    const maxAlignedSlice = Math.max(
      fmt.frameBytes,
      Math.floor(MAX_SLICE_BYTES / fmt.frameBytes) * fmt.frameBytes,
    );
    const segments = [];

    if (!subsampled) {
      // Full PCM path (<= 128 MB): visit EVERY chunk, splitting any > 2 MB chunk into aligned <= 2 MB sub-slices
      for (let c = 0; c < track.chunkCount; c++) {
        const off = track.chunkOffsets[c];
        const sz = track.chunkByteSizes[c];
        if (!Number.isFinite(off) || off < 0 || sz <= 0 || off >= fileSize) continue;
        const avail = Math.min(sz, fileSize - off);
        const totalFrames = Math.floor(avail / fmt.frameBytes);
        if (totalFrames <= 0) continue;

        const alignedAvail = totalFrames * fmt.frameBytes;
        const chunkStartSec = track.timescale > 0 ? track.chunkStartTicks[c] / track.timescale : 0;
        const chunkDurSec =
          track.timescale > 0 && track.chunkDurTicks[c] > 0
            ? track.chunkDurTicks[c] / track.timescale
            : totalFrames / sr;

        let byteOff = 0;
        while (byteOff < alignedAvail) {
          const subBytes = Math.min(maxAlignedSlice, alignedAvail - byteOff);
          const frameStart = byteOff / fmt.frameBytes;
          const subFrames = subBytes / fmt.frameBytes;
          segments.push({
            start: off + byteOff,
            end: off + byteOff + subBytes,
            startSec: chunkStartSec + (frameStart / totalFrames) * chunkDurSec,
            durSec: (subFrames / totalFrames) * chunkDurSec,
          });
          byteOff += subBytes;
        }
      }
    } else {
      // Large PCM path (> 128 MB): uniform within-chunk 16 KB–64 KB windows distributed across the entire timeline
      const winTargetRaw = clamp(
        Math.floor(TARGET_STRIDED_PCM_BYTES / 2048),
        16 * 1024,
        64 * 1024,
      );
      const winBytes = Math.max(
        fmt.frameBytes,
        Math.min(maxAlignedSlice, Math.floor(winTargetRaw / fmt.frameBytes) * fmt.frameBytes),
      );
      const maxWindows = Math.max(256, Math.min(4096, Math.floor(TARGET_STRIDED_PCM_BYTES / winBytes)));

      // Collect non-empty chunks
      const validChunks = [];
      let totalValidBytes = 0;
      for (let c = 0; c < track.chunkCount; c++) {
        const off = track.chunkOffsets[c];
        const sz = track.chunkByteSizes[c];
        if (!Number.isFinite(off) || off < 0 || sz <= 0 || off >= fileSize) continue;
        const avail = Math.min(sz, fileSize - off);
        const totalFrames = Math.floor(avail / fmt.frameBytes);
        if (totalFrames <= 0) continue;
        const alignedAvail = totalFrames * fmt.frameBytes;
        validChunks.push({ c, off, alignedAvail, totalFrames });
        totalValidBytes += alignedAvail;
      }

      if (validChunks.length <= maxWindows) {
        // Every chunk gets >= 1 evenly spaced window inside it (zero dropped chunks!)
        for (let i = 0; i < validChunks.length; i++) {
          const vc = validChunks[i];
          const chunkStartSec = track.timescale > 0 ? track.chunkStartTicks[vc.c] / track.timescale : 0;
          const chunkDurSec =
            track.timescale > 0 && track.chunkDurTicks[vc.c] > 0
              ? track.chunkDurTicks[vc.c] / track.timescale
              : vc.totalFrames / sr;

          const desiredWins = Math.max(
            1,
            Math.round((vc.alignedAvail / Math.max(1, totalValidBytes)) * maxWindows),
          );
          const maxPossibleWins = Math.max(1, Math.floor(vc.alignedAvail / winBytes));
          const numWins = Math.min(desiredWins, maxPossibleWins);

          if (vc.alignedAvail <= winBytes) {
            segments.push({
              start: vc.off,
              end: vc.off + vc.alignedAvail,
              startSec: chunkStartSec,
              durSec: chunkDurSec,
            });
          } else {
            const strideBytes = vc.alignedAvail / numWins;
            for (let w = 0; w < numWins; w++) {
              const rawOff = Math.floor(w * strideBytes);
              const alignedOff = Math.min(
                vc.alignedAvail - winBytes,
                Math.floor(rawOff / fmt.frameBytes) * fmt.frameBytes,
              );
              const subBytes = Math.min(winBytes, vc.alignedAvail - alignedOff);
              const frameStart = alignedOff / fmt.frameBytes;
              const subFrames = subBytes / fmt.frameBytes;
              segments.push({
                start: vc.off + alignedOff,
                end: vc.off + alignedOff + subBytes,
                startSec: chunkStartSec + (frameStart / vc.totalFrames) * chunkDurSec,
                durSec: (subFrames / vc.totalFrames) * chunkDurSec,
              });
            }
          }
        }
      } else {
        // Very high chunk count (> 4096 small chunks): uniformly sample maxWindows chunks across the whole file
        const step = (validChunks.length - 1) / Math.max(1, maxWindows - 1);
        let lastIdx = -1;
        for (let k = 0; k < maxWindows; k++) {
          const idx = Math.min(validChunks.length - 1, Math.round(k * step));
          if (idx === lastIdx) continue;
          lastIdx = idx;
          const vc = validChunks[idx];
          const chunkStartSec = track.timescale > 0 ? track.chunkStartTicks[vc.c] / track.timescale : 0;
          const chunkDurSec =
            track.timescale > 0 && track.chunkDurTicks[vc.c] > 0
              ? track.chunkDurTicks[vc.c] / track.timescale
              : vc.totalFrames / sr;
          const subBytes = Math.min(winBytes, vc.alignedAvail);
          const subFrames = subBytes / fmt.frameBytes;
          segments.push({
            start: vc.off,
            end: vc.off + subBytes,
            startSec: chunkStartSec,
            durSec: (subFrames / vc.totalFrames) * chunkDurSec,
          });
        }
      }
    }

    // Merge nearby segments into batches strictly capped at MAX_SLICE_BYTES (2 MB)
    const batches = [];
    let cur = null;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (
        cur &&
        seg.start >= cur.end &&
        seg.start - cur.end <= STREAM_MERGE_GAP_BYTES &&
        seg.end - cur.start <= MAX_SLICE_BYTES
      ) {
        cur.end = seg.end;
        cur.segments.push(seg);
      } else {
        if (cur) batches.push(cur);
        cur = { start: seg.start, end: seg.end, segments: [seg] };
      }
    }
    if (cur) batches.push(cur);
    return batches;
  }

  async function extractPcmPath(file, track, durationSec, isAborted, reportProgress) {
    if (track.stsd && track.stsd.fourcc === 'lpcm' && ((track.stsd.lpcmFlags || 0) & 0x20) !== 0) {
      return null;
    }
    const fmt = resolvePcmFormat(track.stsd);
    if (!fmt) return null;
    const { dur, totalBins, peaks } = computeBins(track, durationSec);
    const sr = track.stsd.sampleRate || track.timescale || 48000;
    const subsampled = track.totalAudioBytes > MAX_PCM_STREAM_BYTES;
    const sampledBins = subsampled ? new Uint8Array(totalBins) : null;
    const batches = buildPcmReadBatches(track, fmt, sr, file.size, subsampled);

    for (let b = 0; b < batches.length; b++) {
      if (isAborted()) throw new Error('Waveform decode aborted');

      const batch = batches[b];
      const batchBytes = await readSlice(file, batch.start, batch.end);
      if (isAborted()) throw new Error('Waveform decode aborted');
      const view = new DataView(batchBytes.buffer, batchBytes.byteOffset, batchBytes.byteLength);

      for (let si = 0; si < batch.segments.length; si++) {
        const seg = batch.segments[si];
        const relOff = seg.start - batch.start;
        const availBytes = Math.min(seg.end - seg.start, batchBytes.byteLength - relOff);
        if (availBytes < fmt.frameBytes) continue;
        scanPcmSliceIntoPeaks(
          view,
          relOff,
          availBytes,
          fmt,
          seg.startSec,
          seg.durSec,
          dur,
          totalBins,
          peaks,
          sampledBins,
        );
      }

      reportProgress((b + 1) / Math.max(1, batches.length));
      if (b % 4 === 3) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    if (subsampled && sampledBins) {
      bridgeUnsampledBins(peaks, sampledBins);
    }

    normalizePeaks(peaks);
    const result = {
      peaks,
      perSecond: totalBins / dur,
      duration: dur,
      method: 'mp4-pcm',
    };
    if (track.truncated) result.truncated = true;
    return result;
  }

  function buildWebCodecsCandidates(stsd) {
    const sr = stsd.sampleRate || 48000;
    const ch = stsd.channelCount || 2;
    const candidates = [];

    if (stsd.fourcc === 'mp4a') {
      const oti = stsd.esds ? stsd.esds.objectTypeIndication : 0x40;
      const aot = stsd.esds ? stsd.esds.audioObjectType : 2;
      if (oti === 0x69 || oti === 0x6b) {
        candidates.push({ codec: 'mp3', sampleRate: sr, numberOfChannels: ch });
      } else {
        const codecStr =
          oti === 0x40 || !oti
            ? `mp4a.40.${aot || 2}`
            : `mp4a.${oti.toString(16)}`;
        if (stsd.description && stsd.description.byteLength > 0) {
          candidates.push({
            codec: codecStr,
            sampleRate: sr,
            numberOfChannels: ch,
            description: stsd.description,
          });
        }
        candidates.push({ codec: codecStr, sampleRate: sr, numberOfChannels: ch });
        if (codecStr !== 'mp4a.40.2') {
          if (stsd.description && stsd.description.byteLength > 0) {
            candidates.push({
              codec: 'mp4a.40.2',
              sampleRate: sr,
              numberOfChannels: ch,
              description: stsd.description,
            });
          }
          candidates.push({ codec: 'mp4a.40.2', sampleRate: sr, numberOfChannels: ch });
        }
      }
    } else if (stsd.fourcc === 'Opus') {
      if (stsd.description && stsd.description.byteLength > 0) {
        candidates.push({
          codec: 'opus',
          sampleRate: sr,
          numberOfChannels: ch,
          description: stsd.description,
        });
      }
      candidates.push({ codec: 'opus', sampleRate: sr, numberOfChannels: ch });
    } else if (stsd.fourcc === 'mp3 ' || stsd.fourcc === '.mp3') {
      candidates.push({ codec: 'mp3', sampleRate: sr, numberOfChannels: ch });
    } else if (stsd.fourcc === 'fLaC') {
      if (stsd.description && stsd.description.byteLength > 0) {
        candidates.push({
          codec: 'flac',
          sampleRate: sr,
          numberOfChannels: ch,
          description: stsd.description,
        });
      }
      candidates.push({ codec: 'flac', sampleRate: sr, numberOfChannels: ch });
    } else if (stsd.fourcc === 'alac') {
      if (stsd.description && stsd.description.byteLength > 0) {
        candidates.push({
          codec: 'alac',
          sampleRate: sr,
          numberOfChannels: ch,
          description: stsd.description,
        });
      }
    }

    return candidates;
  }

  function extractAudioDataIntoPeaks(audioData, peaks, dur, totalBins, scratch, sampledBins) {
    const numFrames = audioData.numberOfFrames;
    const numChannels = audioData.numberOfChannels;
    if (!numFrames || !numChannels) return 0;

    const sampleRate = audioData.sampleRate || 48000;
    const format = audioData.format || 'f32-planar';
    const isPlanar = format.endsWith('-planar');
    const baseFormat = isPlanar ? format.slice(0, -7) : format;
    const baseTimeSec = (audioData.timestamp || 0) / 1e6;

    const spanSec = numFrames / sampleRate;
    const binsCovered = Math.max(1, (spanSec / dur) * totalBins);
    const frameStride = Math.max(1, Math.floor(numFrames / binsCovered / 48));

    let ElemArray = Float32Array;
    let normDiv = 1;
    let u8Mode = false;
    if (baseFormat === 's16') {
      ElemArray = Int16Array;
      normDiv = 32768;
    } else if (baseFormat === 's32') {
      ElemArray = Int32Array;
      normDiv = 2147483648;
    } else if (baseFormat === 'u8') {
      ElemArray = Uint8Array;
      normDiv = 128;
      u8Mode = true;
    }

    const neededElems = isPlanar ? numFrames : numFrames * numChannels;
    const neededBytes = neededElems * ElemArray.BYTES_PER_ELEMENT;
    if (!scratch.buf || scratch.buf.byteLength < neededBytes) {
      scratch.buf = new ArrayBuffer(neededBytes);
    }
    const typed = new ElemArray(scratch.buf, 0, neededElems);

    if (isPlanar) {
      for (let ch = 0; ch < numChannels; ch++) {
        audioData.copyTo(typed, { planeIndex: ch, format });
        for (let i = 0; i < numFrames; i += frameStride) {
          const tSec = baseTimeSec + i / sampleRate;
          const bin = Math.floor((tSec / dur) * totalBins);
          if (bin < 0 || bin >= totalBins) continue;
          const rawVal = typed[i];
          const v = u8Mode ? Math.abs(rawVal - 128) / normDiv : Math.abs(rawVal) / normDiv;
          if (Number.isFinite(v) && v > peaks[bin]) peaks[bin] = v;
          if (sampledBins) sampledBins[bin] = 1;
        }
      }
    } else {
      audioData.copyTo(typed, { planeIndex: 0, format });
      for (let i = 0; i < numFrames; i += frameStride) {
        const tSec = baseTimeSec + i / sampleRate;
        const bin = Math.floor((tSec / dur) * totalBins);
        if (bin < 0 || bin >= totalBins) continue;
        let peak = peaks[bin];
        const base = i * numChannels;
        for (let ch = 0; ch < numChannels; ch++) {
          const raw = typed[base + ch];
          const v = u8Mode ? Math.abs(raw - 128) / normDiv : Math.abs(raw) / normDiv;
          if (Number.isFinite(v) && v > peak) peak = v;
        }
        peaks[bin] = peak;
        if (sampledBins) sampledBins[bin] = 1;
      }
    }

    return numFrames;
  }

  function waitForDequeue(decoder) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (typeof decoder.removeEventListener === 'function') {
          try {
            decoder.removeEventListener('dequeue', finish);
          } catch {
            // ignore
          }
        }
        resolve();
      };
      if (typeof decoder.addEventListener === 'function') {
        try {
          decoder.addEventListener('dequeue', finish, { once: true });
        } catch {
          // ignore
        }
      }
      setTimeout(finish, 4);
    });
  }

  async function extractWebCodecsPath(file, track, durationSec, isAborted, reportProgress) {
    if (typeof global.AudioDecoder !== 'function' || typeof global.EncodedAudioChunk !== 'function') {
      return null;
    }

    const candidates = buildWebCodecsCandidates(track.stsd);
    let acceptedConfig = null;
    for (let i = 0; i < candidates.length; i++) {
      try {
        const support = await global.AudioDecoder.isConfigSupported(candidates[i]);
        if (support && support.supported) {
          acceptedConfig = support.config || candidates[i];
          break;
        }
      } catch {
        // try next candidate
      }
    }
    if (!acceptedConfig) return null;
    if (isAborted()) throw new Error('Waveform decode aborted');

    const { dur, totalBins, peaks } = computeBins(track, durationSec);
    const wasStrided = track.totalAudioBytes > MAX_COMPRESSED_STREAM_BYTES;
    const sampledBins = wasStrided ? new Uint8Array(totalBins) : null;
    const selected = selectChunkIndices(
      track,
      MAX_COMPRESSED_STREAM_BYTES,
      TARGET_STRIDED_COMPRESSED_BYTES,
    );
    const batches = groupChunksIntoBatches(track, selected, file.size);
    if (!batches.length) return null;

    const scratch = { buf: null };
    let decodeError = null;
    let decodedFrames = 0;
    let completedBatches = 0;

    const decoder = new global.AudioDecoder({
      output(audioData) {
        try {
          if (!isAborted()) {
            decodedFrames += extractAudioDataIntoPeaks(
              audioData,
              peaks,
              dur,
              totalBins,
              scratch,
              sampledBins,
            );
          }
        } finally {
          try {
            audioData.close();
          } catch {
            // ignore
          }
        }
      },
      error(err) {
        decodeError = err || new Error('AudioDecoder error');
      },
    });
    activeAudioDecoder = decoder;

    // Monotonic stts cursor to yield exact per-sample durations across selected chunks
    const stts = track.stts;
    let sttsSamplePos = 0;
    let sttsRunIdx = 0;
    let sttsRunRem = stts.counts.length > 0 ? stts.counts[0] : 0;

    function seekSttsToSample(targetSample) {
      let skip = targetSample - sttsSamplePos;
      while (skip > 0 && sttsRunIdx < stts.counts.length) {
        if (sttsRunRem <= 0) {
          sttsRunIdx += 1;
          if (sttsRunIdx >= stts.counts.length) break;
          sttsRunRem = stts.counts[sttsRunIdx];
          continue;
        }
        const take = skip < sttsRunRem ? skip : sttsRunRem;
        sttsRunRem -= take;
        sttsSamplePos += take;
        skip -= take;
      }
    }

    function nextSampleDelta() {
      while (sttsRunIdx < stts.counts.length && sttsRunRem <= 0) {
        sttsRunIdx += 1;
        if (sttsRunIdx < stts.counts.length) {
          sttsRunRem = stts.counts[sttsRunIdx];
        }
      }
      if (sttsRunIdx < stts.counts.length) {
        sttsRunRem -= 1;
        sttsSamplePos += 1;
        return stts.deltas[sttsRunIdx];
      }
      return 1024;
    }

    try {
      decoder.configure(acceptedConfig);

      const timescale = track.timescale || track.stsd.sampleRate || 48000;
      const uniformSz = track.stsz.uniformSize;
      const sizes = track.stsz.sizes;

      for (let b = 0; b < batches.length; b++) {
        if (isAborted()) throw new Error('Waveform decode aborted');
        if (decodeError) break;

        const batch = batches[b];
        const batchBytes = await readSlice(file, batch.start, batch.end);
        if (isAborted()) throw new Error('Waveform decode aborted');

        for (let ci = 0; ci < batch.chunks.length; ci++) {
          if (isAborted()) throw new Error('Waveform decode aborted');
          if (decodeError || decoder.state !== 'configured') break;

          const entry = batch.chunks[ci];
          const isSub = typeof entry === 'object' && entry !== null;
          const c = isSub ? entry.chunkIndex : entry;
          const firstSample = isSub ? entry.firstSample : track.chunkFirstSample[c];
          const sampleCount = isSub ? entry.sampleCount : track.chunkSampleCounts[c];
          let relPos = (isSub ? entry.byteOffset : track.chunkOffsets[c]) - batch.start;
          let tick = isSub ? entry.startTick : track.chunkStartTicks[c];

          seekSttsToSample(firstSample);

          for (let s = 0; s < sampleCount; s++) {
            const sampleIdx = firstSample + s;
            const sz = uniformSz > 0 ? uniformSz : sizes ? sizes[sampleIdx] || 0 : 0;
            const delta = nextSampleDelta();
            if (sz <= 0 || relPos + sz > batchBytes.byteLength) {
              relPos += sz;
              tick += delta;
              continue;
            }

            while (
              decoder.decodeQueueSize > 32 &&
              !decodeError &&
              !isAborted() &&
              decoder.state === 'configured'
            ) {
              await waitForDequeue(decoder);
            }
            if (isAborted()) throw new Error('Waveform decode aborted');
            if (decodeError || decoder.state !== 'configured') break;

            const timestampUs = Math.round((tick / timescale) * 1e6);
            const durationUs = Math.max(1, Math.round((delta / timescale) * 1e6));
            const chunkData = batchBytes.subarray(relPos, relPos + sz);

            try {
              decoder.decode(
                new global.EncodedAudioChunk({
                  type: 'key',
                  timestamp: timestampUs,
                  duration: durationUs,
                  data: chunkData,
                }),
              );
            } catch (err) {
              if (isAborted()) throw err;
              decodeError = err || new Error('AudioDecoder decode error');
              break;
            }

            relPos += sz;
            tick += delta;
          }
        }

        if (!decodeError) {
          completedBatches += 1;
        }
        reportProgress((b + 1) / Math.max(1, batches.length));
      }

      if (isAborted()) throw new Error('Waveform decode aborted');
      if (!decodeError && decoder.state === 'configured') {
        try {
          await decoder.flush();
        } catch (err) {
          if (isAborted()) throw err;
          decodeError = err || new Error('AudioDecoder flush error');
        }
      }
      if (isAborted()) throw new Error('Waveform decode aborted');
    } finally {
      scratch.buf = null;
      if (activeAudioDecoder === decoder) {
        activeAudioDecoder = null;
      }
      try {
        if (decoder.state !== 'closed') decoder.close();
      } catch {
        // ignore
      }
    }

    if (decodedFrames === 0) {
      return null;
    }
    if (decodeError && batches.length > 0 && completedBatches / batches.length < 0.95) {
      return null;
    }

    if (wasStrided && sampledBins) {
      bridgeUnsampledBins(peaks, sampledBins);
    }

    normalizePeaks(peaks);
    const result = {
      peaks,
      perSecond: totalBins / dur,
      duration: dur,
      method: 'mp4-webcodecs',
    };
    if (track.truncated) result.truncated = true;
    return result;
  }

  async function extractWebAudioFallback(file, durationSec, isAborted, reportProgress, isIsoContainer) {
    if (file && file.size > MAX_WEBAUDIO_BYTES) {
      throw new Error(
        isIsoContainer
          ? 'File exceeds 300 MB Web Audio limit (streaming decode unavailable)'
          : 'Long non-MP4 file exceeds 300 MB Web Audio limit',
      );
    }
    if (Number.isFinite(durationSec) && durationSec > MAX_WEBAUDIO_DURATION_SEC) {
      throw new Error('Video exceeds 30 min Web Audio limit');
    }

    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) throw new Error('Web Audio unavailable');

    let buf = await file.arrayBuffer();
    if (isAborted()) {
      buf = null;
      throw new Error('Waveform decode aborted');
    }
    reportProgress(0.35);

    const ctx = new AudioCtx();
    activeAudioCtx = ctx;
    let audioBuf = null;
    try {
      audioBuf = await ctx.decodeAudioData(buf);
      buf = null;
      if (isAborted()) {
        audioBuf = null;
        throw new Error('Waveform decode aborted');
      }
      reportProgress(0.75);

      const audioBufDur = audioBuf.duration > 0 ? audioBuf.duration : 0;
      const { dur, totalBins, peaks } = computeBins(audioBufDur, durationSec, audioBufDur);
      const channels = audioBuf.numberOfChannels;
      const len = audioBuf.length;

      if (len > 0) {
        for (let ch = 0; ch < channels; ch++) {
          const data = audioBuf.getChannelData(ch);
          for (let b = 0; b < totalBins; b++) {
            const start = Math.floor((b * len) / totalBins);
            const end = Math.max(start + 1, Math.min(len, Math.floor(((b + 1) * len) / totalBins)));
            const stride = Math.max(1, Math.floor((end - start) / 48));
            let max = peaks[b];
            for (let i = start; i < end; i += stride) {
              const v = Math.abs(data[i]);
              if (v > max) max = v;
            }
            peaks[b] = max;
          }
        }
      }
      audioBuf = null;

      normalizePeaks(peaks);
      reportProgress(1);
      return {
        peaks,
        perSecond: totalBins / dur,
        duration: dur,
        method: 'webaudio',
      };
    } finally {
      buf = null;
      audioBuf = null;
      if (activeAudioCtx === ctx) {
        activeAudioCtx = null;
      }
      if (typeof ctx.close === 'function') {
        try {
          const res = ctx.close();
          if (res && typeof res.catch === 'function') res.catch(() => {});
        } catch {
          // ignore
        }
      }
    }
  }

  async function extractEmbeddedTimecode(file) {
    if (!file || typeof file.slice !== 'function' || !Number.isFinite(file.size) || file.size < 8) {
      return null;
    }
    try {
      const isIso = await probeIsoBmff(file);
      if (!isIso) return null;
      let moov = await findMoovBox(file, () => false);
      if (!moov || !moov.data || moov.data.byteLength === 0) return null;
      const info = parseMoovInfo(moov.data);
      moov.data = null;
      moov = null;
      if (!info.tmcd) return null;
      return await resolveEmbeddedTimecode(file, info.tmcd, () => false, info.videoFps);
    } catch {
      return null;
    }
  }

  async function extractWaveformFromFile(file, durationSecOrOpts) {
    abortWaveformDecode();
    const mySeq = activeDecodeSeq;
    const isAborted = () => mySeq !== activeDecodeSeq;

    let durationSec = 0;
    let onProgress = null;
    if (typeof durationSecOrOpts === 'number') {
      durationSec = durationSecOrOpts;
    } else if (durationSecOrOpts && typeof durationSecOrOpts === 'object') {
      durationSec = Number(durationSecOrOpts.durationSec) || 0;
      if (typeof durationSecOrOpts.onProgress === 'function') {
        onProgress = durationSecOrOpts.onProgress;
      }
    }

    const reportProgress = (p) => {
      if (!onProgress || isAborted()) return;
      try {
        onProgress(clamp(p, 0, 1));
      } catch {
        // ignore listener errors
      }
    };

    if (!file) {
      throw new Error('No file provided for waveform extraction');
    }

    let isIso = false;
    try {
      isIso = await probeIsoBmff(file);
    } catch {
      isIso = false;
    }
    if (isAborted()) throw new Error('Waveform decode aborted');

    let embeddedTimecode = null;
    let videoFps = null;

    if (isIso) {
      let moovInfo = null;
      let sawMoov = false;
      try {
        let moov = await findMoovBox(file, isAborted);
        if (moov && moov.data && moov.data.byteLength > 0) {
          sawMoov = true;
          moovInfo = parseMoovInfo(moov.data);
          // Immediately release raw moov bytes so video sample tables can be GC'd
          moov.data = null;
          moov = null;
        }
      } catch (err) {
        if (isAborted()) throw new Error('Waveform decode aborted');
        moovInfo = null;
      }

      if (moovInfo && Number.isFinite(moovInfo.videoFps) && moovInfo.videoFps > 0) {
        videoFps = moovInfo.videoFps;
      }

      if (moovInfo && moovInfo.tmcd) {
        try {
          embeddedTimecode = await resolveEmbeddedTimecode(file, moovInfo.tmcd, isAborted, videoFps);
        } catch {
          embeddedTimecode = null;
        }
        if (isAborted()) throw new Error('Waveform decode aborted');
      }

      if (sawMoov && moovInfo && !moovInfo.sawAudioTrack) {
        const err = new Error('No audio track found');
        err.embeddedTimecode = embeddedTimecode;
        err.videoFps = videoFps;
        throw err;
      }

      if (moovInfo && moovInfo.audioTracks.length > 0) {
        const tracks = moovInfo.audioTracks;
        const needsMoof = tracks.some((t) => t.chunkCount === 0 && t.trackId > 0);
        if (needsMoof) {
          try {
            await populateFragmentedAudioTracks(file, tracks, moovInfo.trexMap, isAborted);
          } catch (err) {
            if (isAborted()) throw new Error('Waveform decode aborted');
          }
          // Re-sort so supported tracks with populated fragments come first
          tracks.sort((a, b) => {
            if (a.supported !== b.supported) return a.supported ? -1 : 1;
            const aHas = a.chunkCount > 0 && a.totalAudioBytes > 0 ? 1 : 0;
            const bHas = b.chunkCount > 0 && b.totalAudioBytes > 0 ? 1 : 0;
            if (aHas !== bHas) return bHas - aHas;
            return a.trackIndex - b.trackIndex;
          });
        }

        for (let ti = 0; ti < tracks.length; ti++) {
          const track = tracks[ti];
          if (!track || track.chunkCount <= 0) continue;

          if (track.isPcm) {
            try {
              const res = await extractPcmPath(file, track, durationSec, isAborted, reportProgress);
              if (res) {
                res.embeddedTimecode = embeddedTimecode;
                res.videoFps = videoFps;
                if (track.truncated) res.truncated = true;
                return res;
              }
            } catch (err) {
              if (isAborted()) throw new Error('Waveform decode aborted');
              // Try next audio track or Web Audio fallback
            }
          } else {
            try {
              const res = await extractWebCodecsPath(file, track, durationSec, isAborted, reportProgress);
              if (res) {
                res.embeddedTimecode = embeddedTimecode;
                res.videoFps = videoFps;
                if (track.truncated) res.truncated = true;
                return res;
              }
            } catch (err) {
              if (isAborted()) throw new Error('Waveform decode aborted');
              // Try next audio track or Web Audio fallback
            }
          }
        }
      }
    }

    try {
      const fallbackRes = await extractWebAudioFallback(file, durationSec, isAborted, reportProgress, isIso);
      fallbackRes.embeddedTimecode = embeddedTimecode;
      fallbackRes.videoFps = videoFps;
      return fallbackRes;
    } catch (err) {
      if (err && typeof err === 'object') {
        err.embeddedTimecode = embeddedTimecode;
        err.videoFps = videoFps;
      }
      throw err;
    }
  }

  Cutmark.extractWaveformFromFile = extractWaveformFromFile;
  Cutmark.extractEmbeddedTimecode = extractEmbeddedTimecode;
  Cutmark.abortWaveformDecode = abortWaveformDecode;
  Cutmark._waveformInternals = {
    MAX_MOOF_COUNT,
    probeIsoBmff,
    findMoovBox,
    parseStsd,
    parseMoovInfo,
    parseMoovAudioTrack,
    populateFragmentedAudioTracks,
    snapBroadcastFps,
    resolveEmbeddedTimecode,
    groupChunksIntoBatches,
    computeBins,
    bridgeUnsampledBins,
    parseEsds,
    buildWebCodecsCandidates,
    resolvePcmFormat,
    readPcmSampleAbs,
    scanPcmSliceIntoPeaks,
    extractPcmPath,
    extractWebCodecsPath,
    extractAudioDataIntoPeaks,
  };
})(typeof window !== 'undefined' ? window : globalThis);
