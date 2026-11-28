/* privacy.html і delete-account.html: показати одну мову. Спершу — з якоря (#pl / #uk), інакше за мовою браузера чи
   телефона: uk або ru → українська, решта → польська. Без JavaScript на сторінці видно обидві мови.
   Класичний скрипт у <head>: мова виставляється ще до показу тексту. */
(function () {
  var root = document.documentElement;
  var fromHash = function () { return location.hash === '#uk' || location.hash === '#pl' ? location.hash.slice(1) : null; };
  var fromBrowser = function () {
    var first = (navigator.languages && navigator.languages[0]) || navigator.language || '';
    return /^(uk|ru)/i.test(first) ? 'uk' : 'pl';
  };
  function show(lang) {
    root.lang = lang;
    root.setAttribute('data-lang', lang);
    var article = document.getElementById(lang);
    if (article) document.title = article.getAttribute('data-title');
    document.querySelectorAll('[data-set-lang]').forEach(function (a) { a.setAttribute('aria-current', String(a.getAttribute('data-set-lang') === lang)); });
  }
  show(fromHash() || fromBrowser());
  document.addEventListener('DOMContentLoaded', function () {
    show(root.getAttribute('data-lang'));
    document.querySelectorAll('[data-set-lang]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        var lang = a.getAttribute('data-set-lang');
        history.replaceState(null, '', '#' + lang);
        show(lang);
      });
    });
  });
  window.addEventListener('hashchange', function () { var lang = fromHash(); if (lang) show(lang); });
})();
