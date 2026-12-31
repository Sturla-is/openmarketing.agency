window.oma.onState(({ first, done }) => {
  if (first) document.getElementById('text').textContent = 'The first start takes a few minutes. You can leave this window open.';
  const bar = document.getElementById('bar');
  bar.classList.toggle('known', done !== undefined);
  bar.firstElementChild.style.width = done === undefined ? '' : `${Math.round(done * 100)}%`;
});
