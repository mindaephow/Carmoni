/* 상황 목록을 아래에서 위로 천천히 돌림. 마우스를 올리거나 누르면 멈춤.
   움직임 줄이기를 켠 사람에게는 전체 목록을 그대로 보여 줌. */
(function () {
  // 하루·계절 단추: 고른 목록만 보여 줌
  document.querySelectorAll('.night .tabs button').forEach(function (b) {
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      var night = b.closest('.night');
      night.classList.remove('stop');
      night.querySelectorAll('.tabs button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      night.querySelectorAll('ol').forEach(function (o) { o.hidden = o.dataset.s !== b.dataset.s; });
      night.querySelector('.nwin').scrollTop = 0;
    });
  });
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // 첫 화면의 시간대별 알림도 같은 방식으로 돌림
  var night = document.querySelector('.night');
  if (night) {
    night.querySelectorAll('ol').forEach(function (list) {
      list.style.animationDuration = (list.children.length * 3) + 's';
      Array.prototype.slice.call(list.children).forEach(function (li) {
        var copy = li.cloneNode(true);
        copy.setAttribute('aria-hidden', 'true');
        list.appendChild(copy);
      });
    });
    night.classList.add('rolling');
    night.tabIndex = 0;
    night.addEventListener('click', function () { night.classList.toggle('stop'); });
  }
  var box = document.querySelector('.events');
  if (!box) return;
  box.classList.add('rolling');
  box.querySelectorAll('.ev').forEach(function (card, i) {
    var ul = card.querySelector('ul');
    var count = ul.children.length;
    var win = document.createElement('div');
    win.className = 'win';
    ul.parentNode.insertBefore(win, ul);
    win.appendChild(ul);
    // 끊김 없이 이어지도록 같은 목록을 한 번 더 붙임 (화면 읽기 프로그램에는 숨김)
    Array.prototype.slice.call(ul.children).forEach(function (li) {
      var copy = li.cloneNode(true);
      copy.setAttribute('aria-hidden', 'true');
      ul.appendChild(copy);
    });
    ul.style.animationDuration = (count * 2.6) + 's';
    ul.style.animationDelay = '-' + (i * 1.7) + 's';
    card.tabIndex = 0;
    card.addEventListener('click', function () { card.classList.toggle('stop'); });
  });
})();
