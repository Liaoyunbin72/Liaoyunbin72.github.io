/* ============================================================
   站点交互脚本（无依赖，原生 JS）
   包含：主题切换、移动端菜单、滚动动画、打字机、回到顶部
   ============================================================ */
(function () {
  'use strict';

  /* ---------- 1. 主题切换（记忆偏好） ---------- */
  const root = document.documentElement;
  const themeToggle = document.getElementById('themeToggle');
  const themeIcon = document.getElementById('themeIcon');

  // 读取本地存储或系统偏好
  const savedTheme = localStorage.getItem('site-theme');
  const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const initialTheme = savedTheme || (systemPrefersDark ? 'dark' : 'light');
  setTheme(initialTheme);

  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      const current = root.getAttribute('data-theme');
      setTheme(current === 'dark' ? 'light' : 'dark');
    });
  }

  function setTheme(theme) {
    root.setAttribute('data-theme', theme);
    localStorage.setItem('site-theme', theme);
    if (themeIcon) {
      themeIcon.textContent = theme === 'dark' ? '☀️' : '🌙';
    }
  }

  /* ---------- 2. 移动端菜单 ---------- */
  const menuToggle = document.getElementById('menuToggle');
  const navMenu = document.getElementById('navMenu');

  if (menuToggle && navMenu) {
    menuToggle.addEventListener('click', function () {
      navMenu.classList.toggle('open');
    });

    // 点击链接后关闭菜单
    navMenu.querySelectorAll('a').forEach(function (link) {
      link.addEventListener('click', function () {
        navMenu.classList.remove('open');
      });
    });
  }

  /* ---------- 3. 滚动淡入动画 ---------- */
  const revealElements = document.querySelectorAll('.reveal');

  if ('IntersectionObserver' in window && revealElements.length) {
    const observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('active');
          observer.unobserve(entry.target);
        }
      });
    }, {
      threshold: 0.1,
      rootMargin: '0px 0px -50px 0px'
    });

    revealElements.forEach(function (el) {
      observer.observe(el);
    });
  } else {
    // 降级处理：直接显示
    revealElements.forEach(function (el) {
      el.classList.add('active');
    });
  }

  /* ---------- 4. 打字机效果 ---------- */
  const typingEl = document.getElementById('typing');
  if (typingEl) {
    const words = ['前端工程师', 'Web 开发者', '技术爱好者', '终身学习者'];
    let wordIndex = 0;
    let charIndex = 0;
    let isDeleting = false;

    function type() {
      const currentWord = words[wordIndex];

      if (isDeleting) {
        charIndex--;
        typingEl.textContent = currentWord.substring(0, charIndex);
        if (charIndex === 0) {
          isDeleting = false;
          wordIndex = (wordIndex + 1) % words.length;
          setTimeout(type, 300);
          return;
        }
      } else {
        charIndex++;
        typingEl.textContent = currentWord.substring(0, charIndex);
        if (charIndex === currentWord.length) {
          isDeleting = true;
          setTimeout(type, 2000);
          return;
        }
      }

      setTimeout(type, isDeleting ? 80 : 150);
    }

    type();
  }

  /* ---------- 5. 回到顶部 ---------- */
  const toTop = document.getElementById('toTop');
  if (toTop) {
    window.addEventListener('scroll', function () {
      if (window.scrollY > 400) {
        toTop.classList.add('visible');
      } else {
        toTop.classList.remove('visible');
      }
    });

    toTop.addEventListener('click', function () {
      window.scrollTo({
        top: 0,
        behavior: 'smooth'
      });
    });
  }

  /* ---------- 6. 导航栏滚动高亮 ---------- */
  const navLinks = document.querySelectorAll('.nav-link');
  const sections = document.querySelectorAll('section[id]');

  if (sections.length && navLinks.length) {
    window.addEventListener('scroll', function () {
      let currentId = '';
      sections.forEach(function (section) {
        const sectionTop = section.offsetTop - 100;
        if (window.scrollY >= sectionTop) {
          currentId = section.getAttribute('id');
        }
      });

      navLinks.forEach(function (link) {
        link.classList.remove('active');
        const href = link.getAttribute('href');
        if (href === '#' + currentId) {
          link.classList.add('active');
        }
      });
    });
  }

  /* ---------- 7. 自动填充年份 ---------- */
  const yearEls = document.querySelectorAll('#year');
  yearEls.forEach(function (el) {
    el.textContent = new Date().getFullYear();
  });
})();
