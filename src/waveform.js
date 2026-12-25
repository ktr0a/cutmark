/* Cutmark — streaming ISO-BMFF (MP4/MOV/M4V) audio-track waveform extractor (<40 MB RAM for 1–4 GB files) */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const clamp =
    (Cutmark.utils && Cutmark.utils.clamp) ||
    function (val, min, max) {
      return Math.max(min, Math.min(max, val));
    };

  const MAX_TOP_BOXES = 512;
  const MAX_CHILD_BOXES = 4096;
  const MAX_MOOV_BYTES = 64 * 1024 * 1024;
  const STREAM_BATCH_BYTES = 2 * 1024 * 1024;
  const STREAM_MERGE_GAP_BYTES = 64 * 1024;
  const MAX_COMPRESSED_STREAM_BYTES = 64 * 1024 * 1024;
  const TARGET_STRIDED_COMPRESSED_BYTES = 48 * 1024 * 1024;
  const MAX_PCM_STREAM_BYTES = 128 * 1024 * 1024;
  const TARGET_STRIDED_PCM_BYTES = 96 * 1024 * 1024;
  const MAX_WEBAUDIO_BYTES = 300 * 1024 * 1024;
  const MAX_WEBAUDIO_DURATION_SEC = 1800;

  const ISO_TOP_BOXES = new Set([
    'ftyp',
    'wide',
    'free',
    'skip',
    'moov',
    'mdat',
    'pnot',
    'uuid',
    'meta',
    'pdin',
  ]);

  const PCM_FOURCCS = new Set(['sowt', 'twos', 'fl32', 'lpcm', 'raw ', 'in24', 'in32']);
  const AAC_SAMPLE_RATES = [
    96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
  ];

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
        sampleSize: 16,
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
    let sampleSize = view.getUint16(ed + 18, false) || 16;
    let sampleRate = view.getUint32(ed + 24, false) / 65536;
    let bytesPerFrame = 0;
    let lpcmFlags = 0;
    let childStart = ed + 28;

    if (qtVersion === 1 && ed + 44 <= entryEnd) {
      bytesPerFrame = view.getUint32(ed + 36, false);
      const bytesPerSample = view.getUint32(ed + 40, false);
      if (bytesPerSample > 0 && sampleSize === 0) {
        sampleSize = bytesPerSample * 8;
      }
      childStart = ed + 44;
    } else if (qtVersion === 2 && ed + 64 <= entryEnd) {
      const srFloat = view.getFloat64(ed + 28, false);
      if (Number.isFinite(srFloat) && srFloat > 0) sampleRate = srFloat;
      const ch32 = view.getUint32(ed + 36, false);
      if (ch32 > 0) channelCount = ch32;
      const bits32 = view.getUint32(ed + 44, false);
      if (bits32 > 0) sampleSize = bits32;
      lpcmFlags = view.getUint32(ed + 48, false);
      bytesPerFrame = view.getUint32(ed + 52, false);
      childStart = ed + 64;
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
      if (esds.ascSampleRate > 0 && (!sampleRate || sampleRate < 1000)) {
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

  function parseMoovAudioTrack(moovBytes) {
    const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);
    const moovChildren = iterateBoxes(moovBytes, view, 0, moovBytes.byteLength);
    let sawAudioTrack = false;

    for (let i = 0; i < moovChildren.length; i++) {
      const trak = moovChildren[i];
      if (trak.type !== 'trak') continue;

      const trakChildren = iterateBoxes(moovBytes, view, trak.dataStart, trak.end);
      const mdia = findFirstBox(trakChildren, 'mdia');
      if (!mdia) continue;

      const mdiaChildren = iterateBoxes(moovBytes, view, mdia.dataStart, mdia.end);
      const hdlr = findFirstBox(mdiaChildren, 'hdlr');
      if (!hdlr || hdlr.dataStart + 12 > hdlr.end) continue;

      const handlerType = readFourCC(view, hdlr.dataStart + 8);
      if (handlerType !== 'soun') continue;
      sawAudioTrack = true;

      const mdhdBox = findFirstBox(mdiaChildren, 'mdhd');
      const minf = findFirstBox(mdiaChildren, 'minf');
      if (!minf) continue;

      const minfChildren = iterateBoxes(moovBytes, view, minf.dataStart, minf.end);
      const stbl = findFirstBox(minfChildren, 'stbl');
      if (!stbl) continue;

      const stblChildren = iterateBoxes(moovBytes, view, stbl.dataStart, stbl.end);
      const stsdBox = findFirstBox(stblChildren, 'stsd');
      const sttsBox = findFirstBox(stblChildren, 'stts');
      const stscBox = findFirstBox(stblChildren, 'stsc');
      const stszBox = findFirstBox(stblChildren, 'stsz');
      const stcoBox = findFirstBox(stblChildren, 'stco');
      const co64Box = findFirstBox(stblChildren, 'co64');

      if (!stsdBox || !stscBox || !stszBox || (!stcoBox && !co64Box)) continue;

      const stsd = parseStsd(moovBytes, view, stsdBox);
      if (!stsd) continue;

      const mdhd = mdhdBox ? parseMdhd(moovBytes, view, mdhdBox) : { timescale: 0, duration: 0, durationSec: 0 };
      const stts = sttsBox ? parseStts(view, sttsBox) : { counts: new Uint32Array(0), deltas: new Uint32Array(0) };
      const stsc = parseStsc(view, stscBox);
      const stsz = parseStsz(view, stszBox);
      const chunkOffsets = co64Box
        ? parseChunkOffsets(view, co64Box, true)
        : parseChunkOffsets(view, stcoBox, false);

      if (chunkOffsets.length === 0 || stsc.firstChunk.length === 0) continue;

      const timescale = mdhd.timescale || stsd.sampleRate || 48000;
      const isPcm = PCM_FOURCCS.has(stsd.fourcc);
      const pcmFrameBytes = isPcm
        ? stsd.bytesPerFrame > 0
          ? stsd.bytesPerFrame
          : Math.max(1, Math.ceil(stsd.sampleSize / 8) * stsd.channelCount)
        : 0;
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

      const totalTrackDurSec = timescale > 0 && curTick > 0 ? curTick / timescale : 0;

      return {
        sawAudioTrack: true,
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
        chunkCount,
        chunkOffsets,
        chunkByteSizes,
        chunkSampleCounts,
        chunkFirstSample,
        chunkStartTicks,
        chunkDurTicks,
        totalAudioBytes,
        totalTrackDurSec,
      };
    }

    return { sawAudioTrack };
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

  function computeBins(mdhdDurSec, durationSec, totalTrackDurSec) {
    const dur =
      (mdhdDurSec > 0 ? mdhdDurSec : 0) ||
      (Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0) ||
      (totalTrackDurSec > 0 ? totalTrackDurSec : 0) ||
      1;
    const perSec = clamp(Math.round(4000 / Math.max(1, dur)), 8, 60);
    const totalBins = Math.max(120, Math.min(8000, Math.ceil(dur * perSec)));
    return { dur, perSec, totalBins, peaks: new Float32Array(totalBins) };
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
    const fourcc = stsd.fourcc;
    const channels = Math.max(1, stsd.channelCount || 1);
    let bits = stsd.sampleSize || 16;
    let isFloat = false;
    let isSigned = true;
    let isLittleEndian = true;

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
      if (stsd.littleEndianFlag !== null) isLittleEndian = stsd.littleEndianFlag;
    }

    const bytesPerSample = Math.max(1, Math.ceil(bits / 8));
    const frameBytes = stsd.bytesPerFrame > 0 ? stsd.bytesPerFrame : bytesPerSample * channels;

    return { channels, bits, bytesPerSample, frameBytes, isFloat, isSigned, isLittleEndian };
  }

  function readPcmSampleAbs(view, offset, fmt) {
    if (fmt.isFloat) {
      if (fmt.bits === 64) return Math.min(1, Math.abs(view.getFloat64(offset, fmt.isLittleEndian)));
      return Math.min(1, Math.abs(view.getFloat32(offset, fmt.isLittleEndian)));
    }
    if (fmt.bytesPerSample === 1) {
      if (fmt.isSigned) return Math.abs(view.getInt8(offset)) / 128;
      return Math.abs(view.getUint8(offset) - 128) / 128;
    }
    if (fmt.bytesPerSample === 2) {
      if (fmt.isSigned) return Math.abs(view.getInt16(offset, fmt.isLittleEndian)) / 32768;
      return Math.abs(view.getUint16(offset, fmt.isLittleEndian) - 32768) / 32768;
    }
    if (fmt.bytesPerSample === 3) {
      const b0 = view.getUint8(offset);
      const b1 = view.getUint8(offset + 1);
      const b2 = view.getUint8(offset + 2);
      let val = fmt.isLittleEndian ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
      if (fmt.isSigned && (val & 0x800000)) val -= 0x1000000;
      return Math.abs(fmt.isSigned ? val : val - 0x800000) / 8388608;
    }
    if (fmt.bytesPerSample === 4) {
      if (fmt.isSigned) return Math.abs(view.getInt32(offset, fmt.isLittleEndian)) / 2147483648;
      return Math.abs(view.getUint32(offset, fmt.isLittleEndian) - 2147483648) / 2147483648;
    }
    return 0;
  }

  async function extractPcmPath(file, track, durationSec, isAborted, reportProgress) {
    const { dur, totalBins, peaks } = computeBins(
      track.mdhd.durationSec,
      durationSec,
      track.totalTrackDurSec,
    );
    const fmt = resolvePcmFormat(track.stsd);
    const selected = selectChunkIndices(track, MAX_PCM_STREAM_BYTES, TARGET_STRIDED_PCM_BYTES);
    const batches = groupChunksIntoBatches(track, selected, file.size);
    const sr = track.stsd.sampleRate || track.timescale || 48000;

    for (let b = 0; b < batches.length; b++) {
      if (isAborted()) throw new Error('Waveform decode aborted');

      const batch = batches[b];
      const batchBytes = await readSlice(file, batch.start, batch.end);
      if (isAborted()) throw new Error('Waveform decode aborted');
      const view = new DataView(batchBytes.buffer, batchBytes.byteOffset, batchBytes.byteLength);

      for (let ci = 0; ci < batch.chunks.length; ci++) {
        const c = batch.chunks[ci];
        const relOff = track.chunkOffsets[c] - batch.start;
        const availBytes = Math.min(track.chunkByteSizes[c], batchBytes.byteLength - relOff);
        if (availBytes < fmt.frameBytes) continue;

        const numFrames = Math.floor(availBytes / fmt.frameBytes);
        if (numFrames <= 0) continue;

        const startSec = track.timescale > 0 ? track.chunkStartTicks[c] / track.timescale : 0;
        const durSecChunk =
          track.timescale > 0 && track.chunkDurTicks[c] > 0
            ? track.chunkDurTicks[c] / track.timescale
            : numFrames / sr;

        // Stride within large chunks while still sampling >= 48 frames per waveform bin
        const binsCovered = Math.max(1, (durSecChunk / dur) * totalBins);
        const framesPerBin = numFrames / binsCovered;
        const frameStride = Math.max(1, Math.floor(framesPerBin / 48));

        for (let f = 0; f < numFrames; f += frameStride) {
          const frameBytePos = relOff + f * fmt.frameBytes;
          if (frameBytePos + fmt.frameBytes > batchBytes.byteLength) break;

          const tSec = startSec + (f / numFrames) * durSecChunk;
          const bin = clamp(Math.floor((tSec / dur) * totalBins), 0, totalBins - 1);
          let peak = peaks[bin];

          for (let ch = 0; ch < fmt.channels; ch++) {
            const samplePos = frameBytePos + ch * fmt.bytesPerSample;
            if (samplePos + fmt.bytesPerSample > batchBytes.byteLength) break;
            const v = readPcmSampleAbs(view, samplePos, fmt);
            if (v > peak) peak = v;
          }
          peaks[bin] = peak;
        }
      }

      reportProgress((b + 1) / Math.max(1, batches.length));
      if (b % 4 === 3) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    normalizePeaks(peaks);
    return {
      peaks,
      perSecond: totalBins / dur,
      duration: dur,
      method: 'mp4-pcm',
    };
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

  function extractAudioDataIntoPeaks(audioData, peaks, dur, totalBins, scratch) {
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
          const v = u8Mode ? Math.abs(typed[i] - 128) / normDiv : Math.abs(typed[i]) / normDiv;
          if (v > peaks[bin]) peaks[bin] = v;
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
          if (v > peak) peak = v;
        }
        peaks[bin] = peak;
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

    const { dur, totalBins, peaks } = computeBins(
      track.mdhd.durationSec,
      durationSec,
      track.totalTrackDurSec,
    );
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

    const decoder = new global.AudioDecoder({
      output(audioData) {
        try {
          if (!isAborted()) {
            decodedFrames += extractAudioDataIntoPeaks(audioData, peaks, dur, totalBins, scratch);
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

          const c = batch.chunks[ci];
          const firstSample = track.chunkFirstSample[c];
          const sampleCount = track.chunkSampleCounts[c];
          let relPos = track.chunkOffsets[c] - batch.start;
          let tick = track.chunkStartTicks[c];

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

            decoder.decode(
              new global.EncodedAudioChunk({
                type: 'key',
                timestamp: timestampUs,
                duration: durationUs,
                data: chunkData,
              }),
            );

            relPos += sz;
            tick += delta;
          }
        }

        reportProgress((b + 1) / Math.max(1, batches.length));
      }

      if (isAborted()) throw new Error('Waveform decode aborted');
      if (!decodeError && decoder.state === 'configured') {
        await decoder.flush();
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

    if (decodeError || decodedFrames === 0) {
      return null;
    }

    normalizePeaks(peaks);
    return {
      peaks,
      perSecond: totalBins / dur,
      duration: dur,
      method: 'mp4-webcodecs',
    };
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

      const dur =
        audioBuf.duration > 0
          ? audioBuf.duration
          : Number.isFinite(durationSec) && durationSec > 0
            ? durationSec
            : 1;
      const perSec = clamp(Math.round(4000 / Math.max(1, dur)), 8, 60);
      const totalBins = Math.max(120, Math.min(8000, Math.ceil(dur * perSec)));
      const peaks = new Float32Array(totalBins);
      const channels = audioBuf.numberOfChannels;
      const len = audioBuf.length;
      const samplesPerBin = Math.max(1, Math.floor(len / totalBins));

      for (let ch = 0; ch < channels; ch++) {
        const data = audioBuf.getChannelData(ch);
        for (let b = 0; b < totalBins; b++) {
          const start = b * samplesPerBin;
          const end = Math.min(len, start + samplesPerBin);
          const stride = Math.max(1, Math.floor((end - start) / 48));
          let max = peaks[b];
          for (let i = start; i < end; i += stride) {
            const v = Math.abs(data[i]);
            if (v > max) max = v;
          }
          peaks[b] = max;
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

    if (isIso) {
      let track = null;
      let sawMoov = false;
      try {
        let moov = await findMoovBox(file, isAborted);
        if (moov && moov.data && moov.data.byteLength > 0) {
          sawMoov = true;
          track = parseMoovAudioTrack(moov.data);
          // Immediately release raw moov bytes so video sample tables can be GC'd
          moov.data = null;
          moov = null;
        }
      } catch (err) {
        if (isAborted()) throw new Error('Waveform decode aborted');
        track = null;
      }

      if (sawMoov && track && !track.sawAudioTrack) {
        throw new Error('No audio track found');
      }

      if (track && track.chunkCount > 0) {
        if (track.isPcm) {
          try {
            return await extractPcmPath(file, track, durationSec, isAborted, reportProgress);
          } catch (err) {
            if (isAborted()) throw new Error('Waveform decode aborted');
            // Fall through to Web Audio fallback if small enough
          }
        } else {
          try {
            const res = await extractWebCodecsPath(file, track, durationSec, isAborted, reportProgress);
            if (res) return res;
          } catch (err) {
            if (isAborted()) throw new Error('Waveform decode aborted');
            // Fall through to Web Audio fallback if small enough
          }
        }
      }
    }

    return extractWebAudioFallback(file, durationSec, isAborted, reportProgress, isIso);
  }

  Cutmark.extractWaveformFromFile = extractWaveformFromFile;
  Cutmark.abortWaveformDecode = abortWaveformDecode;
  Cutmark._waveformInternals = {
    probeIsoBmff,
    findMoovBox,
    parseMoovAudioTrack,
    parseEsds,
    buildWebCodecsCandidates,
    resolvePcmFormat,
    extractAudioDataIntoPeaks,
  };
})(typeof window !== 'undefined' ? window : globalThis);
