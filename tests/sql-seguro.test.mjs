// Garante que dado vindo do WhatsApp entra no banco como parâmetro, nunca como SQL.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const ler = (c) => readFileSync(new URL(`../${c}`, import.meta.url), 'utf8');
const fluxo = JSON.parse(ler('n8n-workflows/agente-whatsapp.json'));
const consulta = (nome) => fluxo.nodes.find((n) => n.name === nome).parameters.query;
const CHAT = '5500000000000@c.us';
const ATAQUES = [
  "oi'); DELETE FROM crm_estagios; --",
  '$txt$; DELETE FROM crm_estagios; SELECT $txt$',
  "' OR '1'='1",
];
let db;

before(async () => {
  db = await PGlite.create({ extensions: { pgcrypto } });
  for (const a of ['00-extensoes', '01-estrutura', '02-dados-iniciais']) {
    await db.exec(ler(`sql/init/${a}.sql`));
    // No Docker cada arquivo roda em uma sessão nova; aqui a sessão é uma só.
    await db.exec('SET search_path = public');
  }
});

const estagios = async () => (await db.query('SELECT count(*)::int AS n FROM crm_estagios')).rows[0].n;

test('nenhum nó Postgres monta SQL com expressão do n8n', () => {
  const nos = fluxo.nodes.filter((n) => /postgres(Tool)?$/.test(n.type) && n.parameters.query);
  assert.ok(nos.length > 5);
  for (const n of nos) assert.ok(!n.parameters.query.includes('{{'), n.name);
});

test('mensagem maliciosa volta como texto e não executa nada', async () => {
  const antes = await estagios();
  assert.ok(antes > 0);
  for (const texto of ATAQUES) {
    const { rows } = await db.query(consulta('Checa contexto'), [CHAT, texto]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].texto, texto);
    assert.equal(rows[0].pausado, 0);
  }
  assert.equal(await estagios(), antes);
});

test('idioma, áudio e pausa gravam o valor recebido', async () => {
  await db.query(consulta('Salva idioma'), [CHAT, 'es']);
  await db.query(consulta('Registra audio'), [CHAT, 'boas-vindas']);
  await db.query(consulta('PAUSA (cliente pediu)'), [CHAT]);
  const { rows } = await db.query(consulta('Checa contexto'), [CHAT, 'hola']);
  assert.equal(rows[0].idioma_salvo, 'es');
  assert.equal(rows[0].ja_enviados, 'boas-vindas');
  assert.equal(rows[0].pausado, 1);
});

test('humano assume: pausa o contato e ignora grupo', async () => {
  const q = consulta('PAUSA (humano assumiu)');
  await db.query(q, ['', '5500000000001@c.us']);
  await db.query(q, ['123@g.us', '']);
  const { rows } = await db.query("SELECT chat_id FROM pausa_humana WHERE motivo LIKE 'Atendente%'");
  assert.deepEqual(rows.map((r) => r.chat_id), ['5500000000001@c.us']);
});
