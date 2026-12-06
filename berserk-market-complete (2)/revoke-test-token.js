
const readline = require('node:readline');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

rl.question('Вставь тот же bm_session: ', async token => {
  try {
    token = token.trim();

    if (!/^[A-Za-z0-9_-]{30,}$/.test(token)) {
      console.log('Некорректный токен');
      return;
    }

    const response = await fetch('http://localhost:3000/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: `bm_session=${token}` }
    });

    console.log('Logout HTTP:', response.status);
    console.log('Ответ:', await response.text());
  } catch (error) {
    console.log('Ошибка:', error.message);
  } finally {
    rl.close();
  }
});
