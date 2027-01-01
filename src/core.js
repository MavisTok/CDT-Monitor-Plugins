/* CDT Monitor Surge — MIT. API semantics adapted from wang4386/CDT-Monitor. */
var CDT = (function () {
  'use strict';
  var CONFIG_KEY = 'cdt.local.config.v1';
  var STATE_KEY = 'cdt.local.state.v1';
  var LOCK_KEY = 'cdt.local.lock.v1';
  var GiB = 1073741824;
  function assert(ok, message) { if (!ok) throw new Error(message); }
  function finite(value) { return typeof value === 'number' && isFinite(value); }
  function plain(value) { return value && typeof value === 'object' && !Array.isArray(value); }
  function text(value) { return typeof value === 'string' && value.trim().length > 0; }
  function clock(value) { return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value); }
  function minutes(value) { var p = value.split(':'); return Number(p[0]) * 60 + Number(p[1]); }
  function booleanField(obj, key, fallback) {
    if (obj[key] === undefined) obj[key] = fallback;
    assert(typeof obj[key] === 'boolean', key + ' 必须是布尔值');
  }
  function https(value) { return typeof value === 'string' && /^https:\/\/[^\s/?#@]+(?::\d+)?(?:[/?#]|$)/i.test(value); }
  // WxPusher personal and app modes, adapted from upstream v2.2.0.
  function wxUIDs(value) {
    return String(value || '').split(/[,，\r\n]/).map(function (uid) { return uid.trim(); }).filter(function (uid, i, list) { return uid && list.indexOf(uid) === i; });
  }
  function validate(input) {
    assert(plain(input), '配置必须是 JSON 对象');
    var c = JSON.parse(JSON.stringify(input));
    if (c.timezoneOffsetMinutes === undefined) c.timezoneOffsetMinutes = 480;
    assert(finite(c.timezoneOffsetMinutes) && c.timezoneOffsetMinutes % 1 === 0 && Math.abs(c.timezoneOffsetMinutes) <= 840, '时区偏移无效');
    if (c.requestTimeoutSeconds === undefined) c.requestTimeoutSeconds = 10;
    assert(finite(c.requestTimeoutSeconds) && c.requestTimeoutSeconds >= 3 && c.requestTimeoutSeconds <= 15, '请求超时必须在 3–15 秒');
    booleanField(c, 'allowControl', false);
    if (c.dailyReportTime === undefined) c.dailyReportTime = '';
    assert(c.dailyReportTime === '' || clock(c.dailyReportTime), '日报时间必须是 HH:mm 或空字符串');
    assert(Array.isArray(c.accounts) && c.accounts.length > 0 && c.accounts.length <= 8, '配置需要 1–8 条账号/实例记录');
    var ids = {}, instances = {};
    c.accounts.forEach(function (a) {
      assert(plain(a), '账号记录必须是对象');
      assert(text(a.id) && /^[a-zA-Z0-9_-]{1,40}$/.test(a.id) && !ids[a.id], 'id 必须唯一，仅使用字母数字下划线短横线');
      ids[a.id] = true;
      booleanField(a, 'enabled', true);
      if (!a.enabled) return;
      assert(text(a.accessKeyId) && /^[A-Za-z0-9]+$/.test(a.accessKeyId), a.id + ': 请填写有效 AccessKey ID');
      assert(text(a.accessKeySecret) && !/填写|YOUR_|CHANGE_ME/.test(a.accessKeySecret), a.id + ': 请填写有效 AccessKey Secret');
      assert(text(a.regionId) && /^[a-z0-9-]+$/.test(a.regionId), a.id + ': regionId 无效');
      if (a.instanceId === undefined) a.instanceId = '';
      assert(a.instanceId === '' || /^i-[a-zA-Z0-9]+$/.test(a.instanceId), a.id + ': instanceId 无效');
      if (a.instanceId) {
        var instanceKey = a.regionId + ':' + a.instanceId;
        assert(!instances[instanceKey], '同一实例不能配置多条控制记录');
        instances[instanceKey] = true;
      }
      if (!text(a.name)) a.name = a.id;
      assert(finite(a.maxTrafficGiB) && a.maxTrafficGiB > 0, a.id + ': maxTrafficGiB 必须大于 0');
      if (a.thresholdPercent === undefined) a.thresholdPercent = 95;
      assert(finite(a.thresholdPercent) && a.thresholdPercent > 0 && a.thresholdPercent <= 100, a.id + ': thresholdPercent 必须在 0–100 内');
      if (a.thresholdAction === undefined) a.thresholdAction = 'notify';
      assert(['notify', 'stop'].indexOf(a.thresholdAction) >= 0, 'thresholdAction 必须是 notify/stop');
      if (a.shutdownMode === undefined) a.shutdownMode = 'KeepCharging';
      assert(['KeepCharging', 'StopCharging'].indexOf(a.shutdownMode) >= 0, 'shutdownMode 必须是 KeepCharging/StopCharging');
      if (a.siteType === undefined) a.siteType = 'china';
      assert(['china', 'international'].indexOf(a.siteType) >= 0, 'siteType 必须是 china/international');
      booleanField(a, 'keepAlive', false);
      booleanField(a, 'billing', false);
      booleanField(a, 'ipv6', false);
      if (a.schedule === undefined) a.schedule = { enabled: false };
      assert(plain(a.schedule), 'schedule 必须是对象');
      booleanField(a.schedule, 'enabled', false);
      if (a.schedule.enabled) {
        assert(clock(a.schedule.start) && clock(a.schedule.stop), '定时启停时间必须为 HH:mm');
        var distance = Math.abs(minutes(a.schedule.start) - minutes(a.schedule.stop));
        assert(Math.min(distance, 1440 - distance) >= 15, '开关机时间至少相隔 15 分钟');
      }
      var automaticControl = a.keepAlive || a.schedule.enabled || a.thresholdAction === 'stop';
      assert(!automaticControl || (c.allowControl && a.instanceId), a.id + ': 自动控制需要 allowControl=true 和 instanceId');
    });
    if (c.notifications === undefined) c.notifications = {};
    assert(plain(c.notifications), 'notifications 必须是对象');
    var n = c.notifications;
    booleanField(n, 'system', true);
    if (n.telegram === undefined) n.telegram = { enabled: false };
    if (n.webhook === undefined) n.webhook = { enabled: false };
    if (n.wxpusher === undefined) n.wxpusher = { enabled: false };
    assert(plain(n.wxpusher), 'WxPusher 通知配置必须是对象');
    var w = n.wxpusher;
    booleanField(w, 'enabled', false);
    if (w.mode === undefined) w.mode = 'spt';
    ['spt', 'appToken', 'uids'].forEach(function (key) {
      if (w[key] === undefined) w[key] = '';
      assert(typeof w[key] === 'string', 'WxPusher 参数类型无效');
      w[key] = w[key].trim();
    });
    if (w.enabled) {
      assert(w.mode === 'spt' || w.mode === 'app', 'WxPusher mode 必须为 spt 或 app');
      if (w.mode === 'spt') assert(/^SPT_[A-Za-z0-9_-]{8,240}$/.test(w.spt), 'WxPusher SPT 无效');
      else {
        var uids = wxUIDs(w.uids);
        assert(text(w.appToken) && !/\s/.test(w.appToken) && uids.length > 0 && uids.every(function (uid) { return /^UID_[A-Za-z0-9_-]+$/.test(uid); }), 'WxPusher AppToken 或 UID 无效');
      }
    }
    assert(plain(n.telegram) && plain(n.webhook), '通知配置必须是对象');
    booleanField(n.telegram, 'enabled', false);
    booleanField(n.webhook, 'enabled', false);
    if (n.telegram.enabled) {
      if (!n.telegram.baseURL) n.telegram.baseURL = 'https://api.telegram.org';
      assert(https(n.telegram.baseURL) && /^[0-9]+:[A-Za-z0-9_-]+$/.test(n.telegram.botToken) && text(n.telegram.chatId), 'Telegram 配置无效（要求 HTTPS）');
    }
    if (n.webhook.enabled) {
      assert(https(n.webhook.url), 'Webhook 必须使用 HTTPS');
      if (n.webhook.headers === undefined) n.webhook.headers = {};
      assert(plain(n.webhook.headers), 'Webhook headers 必须是对象');
      Object.keys(n.webhook.headers).forEach(function (key) { assert(typeof n.webhook.headers[key] === 'string', 'Webhook header 必须为字符串'); });
    }
    return c;
  }
  function utf8(value) {
    var s = unescape(encodeURIComponent(String(value))), out = [];
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }
  function rol(value, shift) { return (value << shift) | (value >>> (32 - shift)); }
  // Pure JavaScript SHA-1/HMAC: works in Surge JSC without Node, WebView or dependencies.
  function sha1(bytes) {
    var data = bytes.slice(), bitLength = data.length * 8;
    data.push(128);
    while (data.length % 64 !== 56) data.push(0);
    var high = Math.floor(bitLength / 4294967296), low = bitLength >>> 0;
    [high, low].forEach(function (word) { for (var j = 3; j >= 0; j--) data.push((word >>> (j * 8)) & 255); });
    var h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    for (var offset = 0; offset < data.length; offset += 64) {
      var w = [], a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
      for (var t = 0; t < 80; t++) {
        if (t < 16) {
          var p = offset + t * 4;
          w[t] = (data[p] << 24) | (data[p + 1] << 16) | (data[p + 2] << 8) | data[p + 3];
        } else w[t] = rol(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
        var f, k;
        if (t < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
        else if (t < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
        else if (t < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; k = 0xca62c1d6; }
        var temp = (rol(a, 5) + f + e + k + w[t]) | 0;
        e = d; d = c; c = rol(b, 30); b = a; a = temp;
      }
      h = [(h[0] + a) | 0, (h[1] + b) | 0, (h[2] + c) | 0, (h[3] + d) | 0, (h[4] + e) | 0];
    }
    var result = [];
    h.forEach(function (word) { for (var j = 3; j >= 0; j--) result.push((word >>> (j * 8)) & 255); });
    return result;
  }
  function base64(bytes) {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
      out += chars[(n >>> 18) & 63] + chars[(n >>> 12) & 63] + (i + 1 < bytes.length ? chars[(n >>> 6) & 63] : '=') + (i + 2 < bytes.length ? chars[n & 63] : '=');
    }
    return out;
  }
  function hmac(key, value) {
    var bytes = utf8(key);
    if (bytes.length > 64) bytes = sha1(bytes);
    while (bytes.length < 64) bytes.push(0);
    return base64(sha1(bytes.map(function (b) { return b ^ 92; }).concat(sha1(bytes.map(function (b) { return b ^ 54; }).concat(utf8(value))))));
  }
  function encode(value) { return encodeURIComponent(String(value)).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); }); }
  function canonical(params) { return Object.keys(params).filter(function (key) { return key !== 'Signature'; }).sort().map(function (key) { return encode(key) + '=' + encode(params[key]); }).join('&'); }
  function signature(params, secret) { return hmac(secret + '&', 'POST&%2F&' + encode(canonical(params))); }
  function trafficClass(region) { return /^cn-/.test(region) && region !== 'cn-hongkong' ? 'china' : 'international'; }
  function array(value) {
    if (Array.isArray(value)) return value;
    if (plain(value) && Array.isArray(value.Item)) return value.Item;
    if (plain(value) && plain(value.Item)) return [value.Item];
    return null;
  }
  function amount(value) {
    assert((typeof value === 'string' && value.trim() !== '') || typeof value === 'number', '返回的数值字段缺失');
    var n = Number(String(value).replace(/,/g, ''));
    assert(isFinite(n) && n >= 0, '返回的数值字段无效');
    return n;
  }
  function money(value) {
    assert((typeof value === 'string' && value.trim() !== '') || typeof value === 'number', '返回的金额字段缺失');
    var n = Number(String(value).replace(/,/g, ''));
    assert(isFinite(n), '返回的金额字段无效');
    return n;
  }
  function traffic(result) {
    var items = array(result.TrafficDetails) || (result.Data && array(result.Data.TrafficDetails));
    assert(items && items.length > 0, 'CDT 响应缺少或为空 TrafficDetails，禁止当成零流量');
    var totals = { china: 0, international: 0 };
    items.forEach(function (item) {
      assert(plain(item) && text(item.BusinessRegionId), 'CDT 地域字段无效');
      totals[trafficClass(item.BusinessRegionId)] += amount(item.Traffic) / GiB;
    });
    return totals;
  }
  function instanceStatus(result, instanceId) {
    var values = result.InstanceStatuses && result.InstanceStatuses.InstanceStatus;
    assert(Array.isArray(values), 'ECS 响应缺少状态列表');
    var found = values.filter(function (v) { return v.InstanceId === instanceId; })[0];
    assert(found && ['Running', 'Stopped', 'Starting', 'Stopping'].indexOf(found.Status) >= 0, '未查到目标实例的有效状态');
    return found.Status;
  }
  function local(now, offset) {
    var d = new Date(now + offset * 60000);
    return { date: d.toISOString().slice(0, 10), cycle: d.toISOString().slice(0, 7), minute: d.getUTCHours() * 60 + d.getUTCMinutes(), hour: d.toISOString().slice(0, 13), label: d.toISOString().slice(0, 16).replace('T', ' ') };
  }
  function due(now, offset, time) {
    if (!clock(time)) return null;
    var elapsed = (local(now, offset).minute - minutes(time) + 1440) % 1440;
    if (elapsed >= 10) return null;
    return local(now - elapsed * 60000, offset).date;
  }
  function inWindow(minute, start, stop) {
    var s = minutes(start), e = minutes(stop);
    return s < e ? minute >= s && minute < e : minute >= s || minute < e;
  }
  function over(a, usage) { return usage >= a.maxTrafficGiB * a.thresholdPercent / 100; }
  // Requires a fresh successful traffic AND exact instance status query for all actions.
  function decide(a, snapshot, now, config) {
    if (!config.allowControl || !a.instanceId || !snapshot.trafficFresh || !snapshot.statusFresh) return null;
    var status = snapshot.status;
    if (status !== 'Stopped' && status !== 'Running') return null;
    if (over(a, snapshot.trafficGiB)) return a.thresholdAction === 'stop' && status === 'Running' ? { action: 'stop', reason: 'threshold', key: 'threshold:' + local(now, config.timezoneOffsetMinutes).cycle } : null;
    if (a.schedule.enabled) {
      var stopDate = due(now, config.timezoneOffsetMinutes, a.schedule.stop);
      if (stopDate) return status === 'Running' ? { action: 'stop', reason: 'schedule', key: 'stop:' + stopDate } : null;
      var startDate = due(now, config.timezoneOffsetMinutes, a.schedule.start);
      if (!snapshot.manualPause && startDate && status === 'Stopped') return { action: 'start', reason: 'schedule', key: 'start:' + startDate };
    }
    if (!snapshot.manualPause && a.keepAlive && status === 'Stopped' && (!a.schedule.enabled || inWindow(local(now, config.timezoneOffsetMinutes).minute, a.schedule.start, a.schedule.stop))) {
      return { action: 'start', reason: 'keepalive', key: 'keepalive' };
    }
    return null;
  }
  function identity(a) { return [a.accessKeyId, a.regionId, a.instanceId, a.siteType].join(':'); }
  function redact(message, config) {
    var out = String(message);
    if (config) {
      config.accounts.forEach(function (a) { [a.accessKeyId, a.accessKeySecret].forEach(function (v) { if (v) out = out.split(v).join('[REDACTED]'); }); });
      var n = config.notifications;
      [n.telegram.botToken, n.webhook.url, n.wxpusher && n.wxpusher.spt, n.wxpusher && n.wxpusher.appToken].concat(wxUIDs(n.wxpusher && n.wxpusher.uids)).forEach(function (v) { if (v) out = out.split(v).join('[REDACTED]'); });
      Object.keys(n.webhook.headers || {}).forEach(function (k) { var v = n.webhook.headers[k]; if (v) out = out.split(v).join('[REDACTED]'); });
    }
    return out.slice(0, 500);
  }
  return { CONFIG_KEY: CONFIG_KEY, STATE_KEY: STATE_KEY, LOCK_KEY: LOCK_KEY, GiB: GiB, assert: assert, validate: validate, wxUIDs: wxUIDs, sha1: sha1, utf8: utf8, hmac: hmac, encode: encode, canonical: canonical, signature: signature, traffic: traffic, trafficClass: trafficClass, amount: amount, money: money, instanceStatus: instanceStatus, local: local, due: due, over: over, decide: decide, identity: identity, redact: redact };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CDT;
