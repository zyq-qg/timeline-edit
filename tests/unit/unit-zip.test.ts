import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  crc32,
  openZipArchive,
  readZip,
  toBytes,
  writeZip,
  writeZipToStream,
} from '../../src/core/zip/zip.ts';

/** 手工构造一个含单条目（支持 method 8 deflate-raw）的经典 32 位 zip，用于验证外部压缩包兼容性 */
function buildRawDeflateZip(name: string, payload: Uint8Array, method = 8): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const crc = crc32(payload);
  const compressed =
    method === 8 ? new Uint8Array(zlib.deflateRawSync(payload)) : payload;

  const local = new Uint8Array(30 + nameBytes.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(6, 0x0800, true);
  lv.setUint16(8, method, true);
  lv.setUint32(14, crc, true);
  lv.setUint32(18, compressed.length, true);
  lv.setUint32(22, payload.length, true);
  lv.setUint16(26, nameBytes.length, true);
  local.set(nameBytes, 30);

  const centralOffset = local.length + compressed.length;
  const cen = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(cen.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(8, 0x0800, true);
  cv.setUint16(10, method, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, compressed.length, true);
  cv.setUint32(24, payload.length, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint32(42, 0, true);
  cen.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, cen.length, true);
  ev.setUint32(16, centralOffset, true);

  const out = new Uint8Array(local.length + compressed.length + cen.length + eocd.length);
  out.set(local, 0);
  out.set(compressed, local.length);
  out.set(cen, centralOffset);
  out.set(eocd, centralOffset + cen.length);
  return out;
}

/**
 * 构造一个虚拟稀疏 5GB ZIP64 Blob（不分配 5GB 内存，只按 .slice(start, end) 返回头尾真实字节），
 * 其中条目位于偏移 5_000_000_000 (> 4GB 32 位上限 4_294_967_295) 处！
 */
function createVirtual5GbZip64Blob(entryName: string, entryText: string): Blob {
  const HIGH_OFFSET = 5_000_000_000; // > 4 GiB!
  const nameBytes = new TextEncoder().encode(entryName);
  const dataBytes = new TextEncoder().encode(entryText);
  const dataCrc = crc32(dataBytes);

  // Local file header with ZIP64 extra field (tag 0x0001, size 16: uncompressed 8B + compressed 8B)
  const localExtra = new Uint8Array(20);
  const lev = new DataView(localExtra.buffer);
  lev.setUint16(0, 0x0001, true);
  lev.setUint16(2, 16, true);
  lev.setBigUint64(4, BigInt(dataBytes.length), true);
  lev.setBigUint64(12, BigInt(dataBytes.length), true);

  const localHeader = new Uint8Array(30 + nameBytes.length + localExtra.length);
  const lhv = new DataView(localHeader.buffer);
  lhv.setUint32(0, 0x04034b50, true);
  lhv.setUint16(4, 45, true); // version 4.5 for ZIP64
  lhv.setUint16(6, 0x0800, true);
  lhv.setUint16(8, 0, true); // store
  lhv.setUint32(14, dataCrc, true);
  lhv.setUint32(18, 0xffffffff, true);
  lhv.setUint32(22, 0xffffffff, true);
  lhv.setUint16(26, nameBytes.length, true);
  lhv.setUint16(28, localExtra.length, true);
  localHeader.set(nameBytes, 30);
  localHeader.set(localExtra, 30 + nameBytes.length);

  // Central directory entry with ZIP64 extra field (uncompressed 8B + compressed 8B + localHeaderOffset 8B = 24B)
  const cenExtra = new Uint8Array(28);
  const cev = new DataView(cenExtra.buffer);
  cev.setUint16(0, 0x0001, true);
  cev.setUint16(2, 24, true);
  cev.setBigUint64(4, BigInt(dataBytes.length), true);
  cev.setBigUint64(12, BigInt(dataBytes.length), true);
  cev.setBigUint64(20, BigInt(HIGH_OFFSET), true);

  const cenHeader = new Uint8Array(46 + nameBytes.length + cenExtra.length);
  const chv = new DataView(cenHeader.buffer);
  chv.setUint32(0, 0x02014b50, true);
  chv.setUint16(4, 45, true);
  chv.setUint16(6, 45, true);
  chv.setUint16(8, 0x0800, true);
  chv.setUint16(10, 0, true);
  chv.setUint32(16, dataCrc, true);
  chv.setUint32(20, 0xffffffff, true);
  chv.setUint32(24, 0xffffffff, true);
  chv.setUint16(28, nameBytes.length, true);
  chv.setUint16(30, cenExtra.length, true);
  chv.setUint32(42, 0xffffffff, true); // triggers ZIP64 extra field lookup!
  cenHeader.set(nameBytes, 46);
  cenHeader.set(cenExtra, 46 + nameBytes.length);

  const cdOffset = HIGH_OFFSET + localHeader.length + dataBytes.length;
  const cdSize = cenHeader.length;

  // ZIP64 End of Central Directory Record (56 bytes)
  const eocd64Offset = cdOffset + cdSize;
  const eocd64 = new Uint8Array(56);
  const e64v = new DataView(eocd64.buffer);
  e64v.setUint32(0, 0x06064b50, true);
  e64v.setBigUint64(4, 44n, true); // size of remaining record
  e64v.setUint16(12, 45, true);
  e64v.setUint16(14, 45, true);
  e64v.setBigUint64(24, 1n, true); // entries on disk
  e64v.setBigUint64(32, 1n, true); // total entries
  e64v.setBigUint64(40, BigInt(cdSize), true);
  e64v.setBigUint64(48, BigInt(cdOffset), true);

  // ZIP64 End of Central Directory Locator (20 bytes)
  const locator = new Uint8Array(20);
  const locv = new DataView(locator.buffer);
  locv.setUint32(0, 0x07064b50, true);
  locv.setUint32(4, 0, true);
  locv.setBigUint64(8, BigInt(eocd64Offset), true);
  locv.setUint32(16, 1, true);

  // Classic EOCD with 0xFFFF / 0xFFFFFFFF markers (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 0xffff, true);
  ev.setUint16(10, 0xffff, true);
  ev.setUint32(12, 0xffffffff, true);
  ev.setUint32(16, 0xffffffff, true);

  // Tail block starting at HIGH_OFFSET
  const tailLen =
    localHeader.length + dataBytes.length + cenHeader.length + eocd64.length + locator.length + eocd.length;
  const tail = new Uint8Array(tailLen);
  let pos = 0;
  for (const chunk of [localHeader, dataBytes, cenHeader, eocd64, locator, eocd]) {
    tail.set(chunk, pos);
    pos += chunk.length;
  }

  const totalSize = HIGH_OFFSET + tail.length;

  class SparseVirtualBlob extends Blob {
    override get size(): number {
      return totalSize;
    }
    override slice(start?: number, end?: number, contentType?: string): Blob {
      const s = start === undefined ? 0 : start < 0 ? Math.max(totalSize + start, 0) : Math.min(start, totalSize);
      const e = end === undefined ? totalSize : end < 0 ? Math.max(totalSize + end, 0) : Math.min(end, totalSize);
      const len = Math.max(0, e - s);
      if (len === 0) return new Blob([], { type: contentType });
      if (len > 32 * 1024 * 1024) {
        throw new Error(`SparseVirtualBlob: unexpected huge slice of ${len} bytes (not streaming!)`);
      }
      const out = new Uint8Array(len);
      // Overlap with [HIGH_OFFSET, totalSize)
      const overlapStart = Math.max(s, HIGH_OFFSET);
      const overlapEnd = Math.min(e, totalSize);
      if (overlapEnd > overlapStart) {
        const srcStart = overlapStart - HIGH_OFFSET;
        const srcEnd = overlapEnd - HIGH_OFFSET;
        const dstStart = overlapStart - s;
        out.set(tail.subarray(srcStart, srcEnd), dstStart);
      }
      return new Blob([out], { type: contentType });
    }
  }

  return new SparseVirtualBlob();
}

describe('unit-zip: ZIP64 流式读写与完整性校验 (R-09.1)', () => {
  it('支持 UTF-8 中文文件名、二进制数据与 0 字节空条目往返', async () => {
    const bin = new Uint8Array([0, 1, 2, 128, 254, 255]);
    const zipBytes = await writeZip([
      { name: 'project.json', bytes: '{"title":"中文时间轴"}' },
      { name: 'assets/封面 图_01.png', bytes: bin },
      { name: 'assets/empty.bin', bytes: new Uint8Array(0) },
    ]);

    // 确认开启了 ZIP64 标记（含 0x06064b50 EOCD64 签名）
    let hasEocd64 = false;
    const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    for (let i = 0; i <= zipBytes.length - 4; i++) {
      if (dv.getUint32(i, true) === 0x06064b50) {
        hasEocd64 = true;
        break;
      }
    }
    assert.equal(hasEocd64, true, '输出的 zip 应包含 ZIP64 EOCD 记录');

    const entries = await readZip(zipBytes);
    assert.equal(entries.length, 3);
    assert.equal(entries[0]?.name, 'project.json');
    assert.equal(new TextDecoder().decode(entries[0]!.bytes), '{"title":"中文时间轴"}');
    assert.equal(entries[1]?.name, 'assets/封面 图_01.png');
    assert.deepEqual(entries[1]?.bytes, bin);
    assert.equal(entries[2]?.name, 'assets/empty.bin');
    assert.equal(entries[2]?.bytes.length, 0);
  });

  it('支持流式写出 writeZipToStream 与按需切片读取 openZipArchive', async () => {
    const chunks: Uint8Array[] = [];
    const sink = new WritableStream<Uint8Array>({
      write(chunk) {
        chunks.push(new Uint8Array(chunk));
      },
    });

    await writeZipToStream(sink, [
      { name: 'project.json', bytes: 'hello-stream' },
      { name: 'assets/a.bin', bytes: new Blob([new Uint8Array([9, 8, 7])]) },
    ]);

    assert.ok(chunks.length >= 2, '应分块流式写入 WritableStream');
    const combined = new Blob(chunks as unknown as BlobPart[]);
    const archive = await openZipArchive(combined);
    try {
      assert.equal(archive.entries.length, 2);
      assert.equal(await archive.entries[0]!.readText(), 'hello-stream');
      assert.deepEqual(await archive.entries[1]!.readBytes(), new Uint8Array([9, 8, 7]));
    } finally {
      await archive.close();
    }
  });

  it('支持超过 4GB 偏移量（5GB 虚拟稀疏包）的 ZIP64 随机访问读取且不爆内存', async () => {
    const virtual5Gb = createVirtual5GbZip64Blob(
      'project.json',
      '{"format":"timeline-edit","version":4,"note":"位于 5GB 偏移之后"}'
    );
    const archive = await openZipArchive(virtual5Gb);
    try {
      assert.equal(archive.entries.length, 1);
      const entry = archive.entries[0]!;
      assert.equal(entry.name, 'project.json');
      assert.equal(entry.offset, 5_000_000_000);
      const text = await entry.readText();
      assert.ok(text.includes('位于 5GB 偏移之后'));
    } finally {
      await archive.close();
    }
  });

  it('兼容读取外部工具生成的 deflate (method=8) 压缩包并校验 CRC', async () => {
    const original = toBytes('这是一段重复文字用于测试外部 deflate 压缩包读取。'.repeat(30));
    const deflatedZip = buildRawDeflateZip('note.md', original, 8);
    const entries = await readZip(deflatedZip);
    assert.equal(entries.length, 1);
    assert.deepEqual(entries[0]!.bytes, original);
  });

  it('任何畸形输入、截断、CRC 损坏均返回 rejected Promise 且带中文错误，绝不同步抛错', async () => {
    // 1. 非法类型 / 空字节 / 随机垃圾字节：调用 readZip 本身不能同步 throw
    for (const bad of [null, undefined, 123, new Uint8Array(0), new Uint8Array(10), toBytes('not a zip at all........................')]) {
      const promise = readZip(bad);
      assert.ok(promise instanceof Promise);
      await assert.rejects(promise, /不是有效的 zip 文件/);
    }

    // 2. 数据字节被篡改 1 bit -> CRC 校验失败拦截（存储模式与 deflate 模式都必须拦截）
    const validStore = await writeZip([{ name: 'data.txt', bytes: 'important-timeline-content' }]);
    const marker = toBytes('important-timeline');
    let hit = -1;
    outer: for (let i = 0; i <= validStore.length - marker.length; i++) {
      for (let j = 0; j < marker.length; j++) {
        if (validStore[i + j] !== marker[j]) continue outer;
      }
      hit = i;
      break;
    }
    assert.ok(hit >= 0);
    const corruptedStore = validStore.slice();
    corruptedStore[hit] = corruptedStore[hit]! ^ 0x01;
    await assert.rejects(readZip(corruptedStore), /CRC 不符/);

    // 3. 中央目录损坏 / 截断
    const truncated = validStore.subarray(0, validStore.length - 10);
    await assert.rejects(readZip(truncated), /zip|损坏|有效/);

    // 4. 不支持的压缩方式（如 method=99）
    const badMethodZip = buildRawDeflateZip('weird.bin', toBytes('hello'), 0);
    const dv = new DataView(badMethodZip.buffer, badMethodZip.byteOffset, badMethodZip.byteLength);
    // 修改本地头与中央目录里的 method 字段为 99
    dv.setUint16(8, 99, true);
    for (let i = 0; i <= badMethodZip.length - 4; i++) {
      if (dv.getUint32(i, true) === 0x02014b50) {
        dv.setUint16(i + 10, 99, true);
        break;
      }
    }
    await assert.rejects(readZip(badMethodZip), /不支持的压缩方式/);
  });
});
