/* 极简 zip 读写器（不依赖第三方库）。
 * 写：只用「存储」方式，不压缩——图片本身已压缩，再压收益极小。
 * 读：支持「存储」与「deflate」，这样用别的工具压缩过的包也能打开。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (typeof input === 'string') return new TextEncoder().encode(input);
    if (input && input.buffer instanceof ArrayBuffer) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new TypeError('zip：无法识别的数据');
  }

  function decodeName(bytes) {
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch (err) {
      return Array.prototype.map.call(bytes, function (b) {
        return String.fromCharCode(b);
      }).join('');
    }
  }

  function findEocd(bytes) {
    var min = Math.max(0, bytes.length - 65557);
    for (var i = bytes.length - 22; i >= min; i--) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b &&
          bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
        return i;
      }
    }
    return -1;
  }

  function inflateRaw(raw) {
    if (typeof DecompressionStream === 'undefined') {
      return Promise.reject(new Error('当前浏览器不支持解压此文件（缺少 DecompressionStream）'));
    }
    var stream = new Blob([raw]).stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).arrayBuffer().then(function (buf) {
      return new Uint8Array(buf);
    });
  }

  /** 读取 zip，返回 Promise<[{name, bytes}]>，目录项会被跳过。 */
  function read(input) {
    // 整个解析过程都包在 Promise 里：中途任何同步抛错都会变成 rejection，
    // 调用方的 .catch 才接得住（以前畸形中央目录会同步抛 RangeError）。
    return Promise.resolve().then(function () {
      var bytes = toBytes(input);
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      var eocd = findEocd(bytes);
      if (eocd < 0 || eocd + 22 > bytes.length) {
        throw new Error('不是有效的 zip 文件');
      }
      var count = view.getUint16(eocd + 10, true);
      var pos = view.getUint32(eocd + 16, true);
      var chain = Promise.resolve();
      var entries = [];

      for (var i = 0; i < count; i++) {
        (function (pos) {
          chain = chain.then(function () {
            // 读中央目录项之前先确认整块都在范围内
            if (pos + 46 > bytes.length) {
              throw new Error('zip 中央目录已损坏：条目越界');
            }
            if (view.getUint32(pos, true) !== 0x02014b50) {
              throw new Error('zip 中央目录已损坏');
            }
            var method = view.getUint16(pos + 10, true);
            var crc = view.getUint32(pos + 16, true);
            var compSize = view.getUint32(pos + 20, true);
            var nameLen = view.getUint16(pos + 28, true);
            var extraLen = view.getUint16(pos + 30, true);
            var commentLen = view.getUint16(pos + 32, true);
            var localOffset = view.getUint32(pos + 42, true);

            if (pos + 46 + nameLen + extraLen + commentLen > bytes.length) {
              throw new Error('zip 中央目录已损坏：条目长度越界');
            }
            var name = decodeName(bytes.subarray(pos + 46, pos + 46 + nameLen));

            if (name.charAt(name.length - 1) === '/') return; // 目录项

            if (localOffset + 30 > bytes.length ||
                view.getUint32(localOffset, true) !== 0x04034b50) {
              throw new Error('zip 条目「' + name + '」已损坏');
            }
            var localNameLen = view.getUint16(localOffset + 26, true);
            var localExtraLen = view.getUint16(localOffset + 28, true);
            var start = localOffset + 30 + localNameLen + localExtraLen;

            // 条目数据被截断时不能静默返回短内容
            if (start + compSize > bytes.length) {
              throw new Error('zip 条目「' + name + '」的数据被截断：' +
                '声明 ' + compSize + ' 字节，实际只剩 ' + Math.max(0, bytes.length - start) + ' 字节');
            }
            var raw = bytes.subarray(start, start + compSize);

            function accept(data) {
              // 校验 CRC：损坏的数据不能静默通过
              var actual = crc32(data);
              if (actual !== crc) {
                throw new Error('zip 条目「' + name + '」校验失败：数据已损坏（CRC 不符）');
              }
              entries.push({ name: name, bytes: data });
            }

            if (method === 0) {
              accept(raw.slice());
              return null;
            }
            if (method === 8) {
              return inflateRaw(raw).then(accept);
            }
            throw new Error('zip 条目「' + name + '」使用了不支持的压缩方式（' + method + '）');
          });
        })(pos);

        if (pos + 46 > bytes.length) {
          throw new Error('zip 中央目录已损坏：条目越界');
        }
        var nameLen = view.getUint16(pos + 28, true);
        var extraLen = view.getUint16(pos + 30, true);
        var commentLen = view.getUint16(pos + 32, true);
        pos += 46 + nameLen + extraLen + commentLen;
      }

      return chain.then(function () { return entries; });
    });
  }

  /** 写出 zip，files = [{name, bytes}]，返回 Uint8Array。 */
  function write(files) {
    var enc = new TextEncoder();
    var now = new Date();
    var dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) |
      (now.getSeconds() >> 1)) & 0xFFFF;
    var dosDate = (((now.getFullYear() - 1980) << 9) |
      ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;

    var parts = [];
    var central = [];
    var offset = 0;

    files.forEach(function (file) {
      var nameBytes = enc.encode(file.name);
      var data = toBytes(file.bytes);
      var crc = crc32(data);

      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);          // 解压所需版本
      lv.setUint16(6, 0x0800, true);      // 文件名使用 UTF-8
      lv.setUint16(8, 0, true);           // 存储，不压缩
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      var cen = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cen.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);          // 生成版本
      cv.setUint16(6, 20, true);          // 解压所需版本
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      cen.set(nameBytes, 46);

      parts.push(local, data);
      central.push(cen);
      offset += local.length + data.length;
    });

    var centralSize = central.reduce(function (sum, c) { return sum + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    var total = offset + centralSize + eocd.length;
    var out = new Uint8Array(total);
    var cursor = 0;
    parts.concat(central, [eocd]).forEach(function (chunk) {
      out.set(chunk, cursor);
      cursor += chunk.length;
    });
    return out;
  }

  TL.zip = { read: read, write: write, crc32: crc32, toBytes: toBytes };
})(typeof window !== 'undefined' ? window : globalThis);
