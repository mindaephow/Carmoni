/* BM6 통신. 통신 방식 출처: 공개된 Home Assistant 통합 Rafciq/BM6 (bm6_connect.py, const.py)
   서비스 FFF0, 쓰기 FFF3, 알림 FFF4, AES-128-CBC(IV 0) */
(function (root) {
  var KEY = new Uint8Array([108,101,97,103,101,110,100,255,254,48,49,48,48,48,48,57]);
  var CMD = 'd1550700000000000000000000000000';
  var ZERO = new Uint8Array(16);

  function hex2bytes(h) { return new Uint8Array(h.match(/../g).map(function (x) { return parseInt(x, 16); })); }
  function bytes2hex(b) { return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }
  function key() { return crypto.subtle.importKey('raw', KEY, 'AES-CBC', false, ['encrypt', 'decrypt']); }

  // 16바이트 한 블록 암호화 (WebCrypto가 붙이는 덧붙임 블록은 잘라 냄)
  async function encryptBlock(plain) {
    var out = await crypto.subtle.encrypt({name: 'AES-CBC', iv: ZERO}, await key(), plain);
    return new Uint8Array(out).slice(0, 16);
  }
  // 덧붙임 없는 16바이트 한 블록 풀기: 올바른 덧붙임 블록을 뒤에 만들어 붙인 뒤 해독
  async function decryptBlock(block) {
    var k = await key();
    var pad = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-CBC', iv: block}, k, new Uint8Array(0)));
    var joined = new Uint8Array(32); joined.set(block, 0); joined.set(pad, 16);
    return new Uint8Array(await crypto.subtle.decrypt({name: 'AES-CBC', iv: ZERO}, k, joined));
  }
  function parse(h) {
    if (h.indexOf('d15507') !== 0) return null;
    var t = parseInt(h.slice(8, 10), 16);
    if (parseInt(h.slice(6, 8), 16) === 1) t = -t;
    return {
      voltage: parseInt(h.slice(14, 18), 16) / 100,
      temp: t,
      soc: parseInt(h.slice(12, 14), 16),
      state: parseInt(h.slice(10, 12), 16)
    };
  }

  // 진짜 기기에서 한 번 읽고 바로 연결을 끊음 (배터리 절약, 다른 앱도 연결 가능)
  async function readDevice(device, log) {
    var server, ch, handler, timer;
    function limit(p, ms, what) {
      return Promise.race([p, new Promise(function (_, no) { setTimeout(function () { no(new Error(what + ' 시간 초과')); }, ms); })]);
    }
    try {
      server = await limit(device.gatt.connect(), 15000, '연결');
      var svc = await limit(server.getPrimaryService(0xfff0), 8000, '서비스 찾기');
      var write = await svc.getCharacteristic(0xfff3);
      ch = await svc.getCharacteristic(0xfff4);
      var got = new Promise(function (ok, no) {
        timer = setTimeout(function () { no(new Error('응답 시간 초과')); }, 10000);
        handler = async function (e) {
          try {
            var v = e.target.value;
            var raw = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
            if (raw.length < 16) return;
            var h = bytes2hex(await decryptBlock(raw.slice(0, 16)));
            log('받음 ' + h);
            var r = parse(h);
            if (r) ok(r);
          } catch (err) { no(err); }
        };
      });
      got.catch(function () {});
      ch.addEventListener('characteristicvaluechanged', handler);
      await ch.startNotifications();
      var enc = await encryptBlock(hex2bytes(CMD));
      log('보냄 ' + CMD);
      await write.writeValue(enc);
      return await got;
    } finally {
      clearTimeout(timer);
      if (ch && handler) ch.removeEventListener('characteristicvaluechanged', handler);
      if (device.gatt.connected) device.gatt.disconnect();
    }
  }

  // 가짜 BM6: 진짜와 같은 모양의 자료를 만들어 암호화하고, 같은 해독 과정을 거침
  async function readFake(voltage, temp, log) {
    function b(n, len) { return ('000' + n.toString(16)).slice(-len); }
    var soc = Math.max(0, Math.min(100, Math.round((voltage - 11.5) / 1.3 * 100)));
    var plain = 'd15507' + b(temp < 0 ? 1 : 0, 2) + b(Math.abs(temp), 2) + b(voltage >= 13.2 ? 2 : voltage < 12 ? 1 : 0, 2) + b(soc, 2) + b(Math.round(voltage * 100), 4) + '00000000000000';
    var enc = await encryptBlock(hex2bytes(plain));
    var h = bytes2hex(await decryptBlock(enc));
    log('가짜 ' + h);
    return parse(h);
  }

  root.BM6 = {readDevice: readDevice, readFake: readFake, parse: parse, encryptBlock: encryptBlock, decryptBlock: decryptBlock, hex2bytes: hex2bytes, bytes2hex: bytes2hex};
})(window);
