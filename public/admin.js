const $ = (id) => document.getElementById(id);
let password = sessionStorage.getItem('admin') || '';

async function call(method, query = '', body) {
  $('message').textContent = 'Working…';
  try {
    const res = await fetch(`/api/admin/albums${query}`, {
      method,
      headers: { authorization: `Bearer ${password}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    sessionStorage.setItem('admin', password);
    $('login').hidden = true;
    $('manage').hidden = false;
    render(data.albums);
    $('message').textContent = '';
    return true;
  } catch (error) {
    $('message').textContent = error.message || 'Something went wrong. Try again.';
    return false;
  }
}

function render(albums) {
  $('albums').replaceChildren(
    ...albums.map((album) => {
      const item = document.createElement('li');
      item.className = 'panel';
      const label = Object.assign(document.createElement('span'), { textContent: `${album.name} · ${album.photos} photos` });
      const remove = Object.assign(document.createElement('button'), { className: 'btn', textContent: 'Remove' });
      // Two clicks, so a stray tap does not take photos off the wall.
      remove.addEventListener('click', () => {
        if (remove.textContent === 'Remove') remove.textContent = 'Tap again to remove';
        else call('DELETE', `?id=${album.id}`);
      });
      item.append(label, remove);
      return item;
    }),
  );
}

$('login').addEventListener('submit', (e) => {
  e.preventDefault();
  password = $('password').value;
  call('GET');
});
$('add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = e.submitter;
  button.disabled = true;
  if (await call('POST', '', { link: $('link').value, name: $('name').value })) e.target.reset();
  button.disabled = false;
});

if (password) call('GET');
