const form = document.querySelector('form');
const username = document.getElementById('username');
const password = document.getElementById('password');
const remember = document.getElementById('remember');
const toggle = document.getElementById('toggle');
const error = document.getElementById('error');
const submit = document.getElementById('submit');

toggle.addEventListener('click', () => {
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  toggle.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
});

form.addEventListener('input', () => {
  error.textContent = '';
  password.removeAttribute('aria-invalid');
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  submit.textContent = '登录中…';
  error.textContent = '';
  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username.value.trim(), password: password.value, remember: remember.checked }),
    });
    if (response.ok) {
      const code = new URLSearchParams(location.search).get('fund');
      location.replace(/^\d{6}$/.test(code || '') ? '/?fund=' + code : '/');
      return;
    }
    const data = await response.json();
    error.textContent = data.error || '登录失败，请稍后重试。';
    if (response.status === 401) {
      password.setAttribute('aria-invalid', 'true');
      password.select();
    }
  } catch {
    error.textContent = '无法连接服务，请检查网络后重试。';
  }
  submit.disabled = false;
  submit.textContent = '登录';
});
