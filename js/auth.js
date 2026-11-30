/* 服务器访问令牌注入（仅同源请求）。
 * 令牌由登录页写入 localStorage；后续所有 fetch 自动带 X-Workbench-Token。
 * 本机未启用令牌时本文件不改变任何行为。
 */
(function () {
  'use strict';
  var KEY = 'xiaobing_workbench_token';
  var nativeFetch = window.fetch.bind(window);

  function currentToken() {
    try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; }
  }

  function isSameOrigin(urlString) {
    try {
      var u = new URL(urlString, location.href);
      return u.origin === location.origin;
    } catch (e) {
      return false;
    }
  }

  window.fetch = function (input, init) {
    var token = currentToken();
    init = init || {};

    if (token) {
      if (typeof Request !== 'undefined' && input instanceof Request) {
        if (isSameOrigin(input.url)) {
          var h1 = new Headers(input.headers);
          h1.set('X-Workbench-Token', token);
          input = new Request(input, { headers: h1 });
        }
      } else {
        var url = typeof input === 'string' ? input : String(input || '');
        if (isSameOrigin(url)) {
          var h2 = new Headers(init.headers || {});
          h2.set('X-Workbench-Token', token);
          init.headers = h2;
        }
      }
    }

    return nativeFetch(input, init).then(function (resp) {
      if (resp.status === 401 && token) {
        try { localStorage.removeItem(KEY); } catch (e) {}
        location.href = '/login.html?reason=expired';
      }
      return resp;
    });
  };
})();
