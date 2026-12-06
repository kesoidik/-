
const readline = require('node:readline');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

const ask = (q) => new Promise(resolve => rl.question(q, resolve));

(async () => {
  try {
    const token = await ask('Вставь bm_session локально (значение не будет выведено): ');

    if (!token || !/^[A-Za-z0-9_-]{30,}$/.test(token.trim())) {
      console.log('ОШИБКА: значение выглядит некорректно.');
      return;
    }

    const response = await fetch('http://localhost:3000/api/auth/me', {
      headers: { Cookie: `bm_session=${token.trim()}` }
    });

    console.log('HTTP status:', response.status);

    const data = await response.json();
    console.log('Авторизован:', Boolean(data.user));
    if (data.user) {
      console.log('Роль:', data.user.role);
      console.log('Email скрыт для безопасности.');
    }
  } catch (error) {
    console.log('Ошибка запроса:', error.message);
  } finally {
    rl.close();
  }
})();
