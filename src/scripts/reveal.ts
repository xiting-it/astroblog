/**
 * 滚动入场动画。
 *
 * 用 IntersectionObserver 而不是滚动事件：只在元素真正进入视口时触发一次，
 * 不占滚动帧。支持 `data-reveal-delay` 做序列错峰。
 */

function initReveal() {
  const targets = document.querySelectorAll<HTMLElement>('[data-reveal]');
  if (targets.length === 0) return;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (reduced || !('IntersectionObserver' in window)) {
    targets.forEach((el) => el.classList.add('is-revealed'));
    return;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const el = entry.target as HTMLElement;
        const delay = Number(el.dataset.revealDelay || 0);
        window.setTimeout(() => el.classList.add('is-revealed'), delay);
        observer.unobserve(el);
      });
    },
    { rootMargin: '0px 0px -12% 0px', threshold: 0.12 }
  );

  targets.forEach((el) => observer.observe(el));
}

document.addEventListener('astro:page-load', initReveal);
