import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { subir, item, ORIGEM } from './ajuda.js';
import { lerConfig } from '../src/config.js';

const HOST = 'dash.aeonfool.com';
const ORIGEM_ADMIN = `https://${HOST}`;
const ADMIN = 'eu@exemplo.com';
const ENV = { ADMIN_EMAIL: ADMIN, ADMIN_HOST: HOST };
const T = (min) => new Date(Date.parse('2026-11-12T10:00:00Z') + min * 60000).toISOString();

async function painel(t, extra = {}) {
    const s = await subir({ env: ENV, ...extra });
    t.after(() => s.fechar());
    const porta = new URL(s.base).port;

    /** O painel responde pelo Host dele; o fetch do Node não deixa trocar o Host, então vai por node:http. */
    function adm(metodo, caminho, { corpo, cookie, host = HOST, origem } = {}) {
        return new Promise((resolve, reject) => {
            const cab = { Host: host };
            if (origem) cab.Origin = origem;
            if (cookie) cab.Cookie = cookie;
            let body;
            if (corpo !== undefined) {
                body = JSON.stringify(corpo);
                cab['Content-Type'] = 'application/json';
                cab['Content-Length'] = Buffer.byteLength(body);
            }
            const req = request({ host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: cab }, (res) => {
                const partes = [];
                res.on('data', (c) => partes.push(c));
                res.on('end', () => {
                    const texto = Buffer.concat(partes).toString('utf8');
                    let json = null;
                    try { json = JSON.parse(texto); } catch { /* html, js ou css */ }
                    resolve({ status: res.statusCode, json, texto, cabecalhos: res.headers, setCookie: String(res.headers['set-cookie'] || '') });
                });
            });
            req.on('error', reject);
            if (body) req.write(body);
            req.end();
        });
    }

    async function entrarAdmin() {
        const antes = s.enviados.length;
        await adm('POST', '/v1/admin/auth/pedir', { corpo: { email: ADMIN }, origem: ORIGEM_ADMIN });
        await s.app.ocioso();
        assert.equal(s.enviados.length, antes + 1);
        const codigo = /é (\d{6})\./.exec(s.enviados[s.enviados.length - 1].texto)[1];
        const r = await adm('POST', '/v1/admin/auth/confirmar', { corpo: { email: ADMIN, codigo }, origem: ORIGEM_ADMIN });
        assert.equal(r.status, 200, JSON.stringify(r.json));
        return r.setCookie.split(';')[0];
    }

    return { s, adm, entrarAdmin };
}

test('configuração: e-mail e host do painel andam juntos, e o host não pode ser o do app', () => {
    const base = { NODE_ENV: 'production', SEGREDO: 'x'.repeat(40), EMAIL_MODO: 'smtp', SMTP_HOST: 'x', SMTP_USUARIO: 'x', SMTP_SENHA: 'x', EMAIL_DE: 'a@aeonfool.com' };
    assert.equal(lerConfig(base).admin, null);
    assert.throws(() => lerConfig({ ...base, ADMIN_EMAIL: ADMIN }), /ADMIN_EMAIL e ADMIN_HOST/);
    assert.throws(() => lerConfig({ ...base, ADMIN_HOST: HOST }), /ADMIN_EMAIL e ADMIN_HOST/);
    assert.throws(() => lerConfig({ ...base, ADMIN_EMAIL: ADMIN, ADMIN_HOST: 'aeonfool.com' }), /mesmo host/);
    assert.throws(() => lerConfig({ ...base, ADMIN_EMAIL: ADMIN, ADMIN_HOST: 'https://dash.aeonfool.com/' }), /só o nome do host/);
    assert.throws(() => lerConfig({ ...base, ADMIN_EMAIL: 'nao-e-email', ADMIN_HOST: HOST }), /precisa ser um e-mail/);
    assert.deepEqual(lerConfig({ ...base, ADMIN_EMAIL: 'Eu@Exemplo.com', ADMIN_HOST: 'DASH.aeonfool.com' }).admin, { email: ADMIN, host: HOST, origem: ORIGEM_ADMIN, origens: [ORIGEM_ADMIN] });
});

test('sem ADMIN_EMAIL e ADMIN_HOST o painel não existe', async (t) => {
    const s = await subir();
    t.after(() => s.fechar());
    assert.equal((await s.chamar('GET', '/v1/admin/resumo', { semOrigem: true })).status, 404);
    assert.equal((await s.chamar('GET', '/', { semOrigem: true })).status, 404);
});

test('a página só sai no host do painel, com política de conteúdo fechada', async (t) => {
    const { s, adm } = await painel(t);
    const r = await adm('GET', '/');
    assert.equal(r.status, 200);
    assert.match(r.cabecalhos['content-type'], /text\/html/);
    assert.match(r.cabecalhos['content-security-policy'], /script-src 'self'/);
    assert.doesNotMatch(r.cabecalhos['content-security-policy'], /unsafe-inline|https?:/);
    assert.match(r.cabecalhos['content-security-policy'], /frame-ancestors 'none'/);
    assert.match(r.texto, /<title>Aeon/);
    assert.match((await adm('GET', '/admin.js')).cabecalhos['content-type'], /javascript/);
    assert.match((await adm('GET', '/admin.css')).cabecalhos['content-type'], /text\/css/);
    // no host da API, nada disso aparece
    assert.equal((await adm('GET', '/', { host: 'api.aeonfool.com' })).status, 404);
    assert.equal((await adm('GET', '/v1/admin/resumo', { host: 'api.aeonfool.com' })).status, 404);
    assert.equal((await s.chamar('GET', '/v1/admin/eu', { semOrigem: true })).status, 404);
});

test('só o e-mail do administrador recebe código, e de fora a resposta é a mesma', async (t) => {
    const { s, adm } = await painel(t);
    const outro = await adm('POST', '/v1/admin/auth/pedir', { corpo: { email: 'curioso@exemplo.com' }, origem: ORIGEM_ADMIN });
    await s.app.ocioso();
    assert.equal(outro.status, 202);
    assert.equal(s.enviados.length, 0);
    const certo = await adm('POST', '/v1/admin/auth/pedir', { corpo: { email: ADMIN }, origem: ORIGEM_ADMIN });
    await s.app.ocioso();
    assert.equal(certo.status, 202);
    assert.deepEqual(certo.json, outro.json);
    assert.equal(s.enviados.length, 1);
    assert.equal(s.enviados[0].para, ADMIN);
    assert.match(s.enviados[0].assunto, /painel/i);
});

test('entrar: código errado não abre, o certo abre com cookie próprio, estrito e seguro', async (t) => {
    const { s, adm } = await painel(t);
    await adm('POST', '/v1/admin/auth/pedir', { corpo: { email: ADMIN }, origem: ORIGEM_ADMIN });
    await s.app.ocioso();
    const codigo = /é (\d{6})\./.exec(s.enviados[0].texto)[1];
    const errado = codigo === '000000' ? '111111' : '000000';
    assert.equal((await adm('POST', '/v1/admin/auth/confirmar', { corpo: { email: ADMIN, codigo: errado }, origem: ORIGEM_ADMIN })).status, 400);
    assert.equal((await adm('POST', '/v1/admin/auth/confirmar', { corpo: { email: 'outro@exemplo.com', codigo }, origem: ORIGEM_ADMIN })).status, 400);
    const ok = await adm('POST', '/v1/admin/auth/confirmar', { corpo: { email: ADMIN, codigo }, origem: ORIGEM_ADMIN });
    assert.equal(ok.status, 200);
    assert.match(ok.setCookie, /^__Host-aeon-admin=/);
    assert.match(ok.setCookie, /HttpOnly/);
    assert.match(ok.setCookie, /Secure/);
    assert.match(ok.setCookie, /SameSite=Strict/);
    const cookie = ok.setCookie.split(';')[0];
    assert.equal((await adm('GET', '/v1/admin/eu', { cookie })).json.email, ADMIN);
    // o código vale uma vez só
    assert.equal((await adm('POST', '/v1/admin/auth/confirmar', { corpo: { email: ADMIN, codigo }, origem: ORIGEM_ADMIN })).status, 400);
});

test('cinco códigos errados bloqueiam, e o certo deixa de valer', async (t) => {
    const { s, adm } = await painel(t);
    await adm('POST', '/v1/admin/auth/pedir', { corpo: { email: ADMIN }, origem: ORIGEM_ADMIN });
    await s.app.ocioso();
    const codigo = /é (\d{6})\./.exec(s.enviados[0].texto)[1];
    const errado = codigo === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) assert.equal((await adm('POST', '/v1/admin/auth/confirmar', { corpo: { email: ADMIN, codigo: errado }, origem: ORIGEM_ADMIN })).status, 400);
    assert.equal((await adm('POST', '/v1/admin/auth/confirmar', { corpo: { email: ADMIN, codigo }, origem: ORIGEM_ADMIN })).status, 400);
});

test('o pedido de código tem limite por IP', async (t) => {
    const { adm } = await painel(t);
    for (let i = 0; i < 5; i++) assert.equal((await adm('POST', '/v1/admin/auth/pedir', { corpo: { email: 'x@exemplo.com' }, origem: ORIGEM_ADMIN })).status, 202);
    assert.equal((await adm('POST', '/v1/admin/auth/pedir', { corpo: { email: 'x@exemplo.com' }, origem: ORIGEM_ADMIN })).status, 429);
});

test('quem muda dados no painel precisa vir do próprio painel (Origin)', async (t) => {
    const { adm } = await painel(t);
    const corpo = { email: ADMIN };
    assert.equal((await adm('POST', '/v1/admin/auth/pedir', { corpo })).status, 403); // sem Origin
    assert.equal((await adm('POST', '/v1/admin/auth/pedir', { corpo, origem: ORIGEM })).status, 403); // Origin do app
    assert.equal((await adm('POST', '/v1/admin/auth/pedir', { corpo, origem: 'https://malvado.example' })).status, 403);
    assert.equal((await adm('POST', '/v1/admin/auth/pedir', { corpo, origem: ORIGEM_ADMIN })).status, 202);
    assert.equal((await adm('GET', '/v1/admin/eu', { origem: 'https://malvado.example' })).status, 403);
});

test('sessão de usuário não abre o painel, e a do painel não abre rotas de usuário', async (t) => {
    const { s, adm, entrarAdmin } = await painel(t);
    const usuario = await s.entrar('ana@exemplo.com', 'Celular');
    assert.equal((await adm('GET', '/v1/admin/resumo', { cookie: usuario })).status, 401);
    assert.equal((await adm('GET', '/v1/admin/resumo')).status, 401);
    const cookieAdmin = await entrarAdmin();
    assert.equal((await s.chamar('GET', '/v1/eu', { cookie: cookieAdmin })).status, 401);
});

test('sessão do painel vence em 12 h sem uso e some ao sair', async (t) => {
    const { s, adm, entrarAdmin } = await painel(t);
    const cookie = await entrarAdmin();
    s.avancar(11 * 60 * 60 * 1000);
    assert.equal((await adm('GET', '/v1/admin/eu', { cookie })).status, 200);
    s.avancar(13 * 60 * 60 * 1000);
    assert.equal((await adm('GET', '/v1/admin/eu', { cookie })).status, 401);

    const outro = await entrarAdmin();
    const saiu = await adm('POST', '/v1/admin/auth/sair', { cookie: outro, origem: ORIGEM_ADMIN });
    assert.equal(saiu.status, 200);
    assert.match(saiu.setCookie, /Max-Age=0/);
    assert.equal((await adm('GET', '/v1/admin/eu', { cookie: outro })).status, 401);
});

test('sessão do painel tem teto de 7 dias mesmo em uso contínuo', async (t) => {
    const { s, adm, entrarAdmin } = await painel(t);
    const cookie = await entrarAdmin();
    for (let i = 0; i < 15; i++) { // 165 h, sempre dentro das 12 h de folga
        s.avancar(11 * 60 * 60 * 1000);
        assert.equal((await adm('GET', '/v1/admin/eu', { cookie })).status, 200);
    }
    s.avancar(11 * 60 * 60 * 1000); // 176 h: passou dos 7 dias
    assert.equal((await adm('GET', '/v1/admin/eu', { cookie })).status, 401);
});

/** Três contas: uma com e-mail e registros, uma anônima e uma encerrada. */
async function popular(s) {
    const ana = await s.entrar('ana@exemplo.com', 'Celular');
    const enviar = (cookie, itens) => s.chamar('POST', '/v1/sync', { cookie, corpo: { desde: 0, itens } });
    await enviar(ana, [
        item('perfil', 'perfil', { apelido: 'Ana' }, T(1)),
        item('mapa', 'm1', { rotulo: 'Meu mapa', data: '1990-05-01', hora: '08:30', local: { nome: 'São Paulo' }, principal: true }, T(2)),
        item('diario', 'd1', { id: 'd1', t: T(3), tipo: 'leitura', cartas: [{ order: 0, pos: 'passado' }], nota: 'minha <b>nota</b> secreta' }, T(3)),
        item('diario', 'd2', { id: 'd2', t: T(4), tipo: 'dia', cartas: [{ order: 5 }], nota: '' }, T(4)),
    ]);
    const anon = await s.chamar('POST', '/v1/auth/anonimo', { corpo: { aparelho: 'Tablet' } });
    assert.equal(anon.status, 201);
    s.avancar(31 * 60 * 1000);
    const bia = await s.entrar('bia@exemplo.com', 'Notebook');
    const apagada = await s.chamar('DELETE', '/v1/conta', { cookie: bia, corpo: { confirmo: 'apagar' } });
    assert.equal(apagada.status, 200);
    return { ana };
}

test('visão geral: contagens por tipo de conta e de conteúdo', async (t) => {
    const { s, adm, entrarAdmin } = await painel(t);
    await popular(s);
    const cookie = await entrarAdmin();
    const r = (await adm('GET', '/v1/admin/resumo', { cookie })).json;
    assert.deepEqual(
        { total: r.contas.total, com_email: r.contas.com_email, anonimas: r.contas.anonimas, encerradas: r.contas.encerradas, com_registros: r.contas.com_registros },
        { total: 2, com_email: 1, anonimas: 1, encerradas: 1, com_registros: 1 },
    );
    assert.equal(r.contas.criadas_hoje, 3);
    assert.equal(r.contas.criadas_7d, 3);
    assert.equal(r.contas.ativas_1d, 2);
    assert.equal(r.conteudo.mapas, 1);
    assert.equal(r.conteudo.diario, 2);
    assert.equal(r.conteudo.perfis, 1);
    assert.ok(r.conteudo.bytes > 100);
    assert.equal(r.criadas_por_dia.length, 30);
    assert.equal(r.criadas_por_dia[29].n, 3);
    assert.equal(r.criadas_por_dia[28].n, 0);
    assert.equal(r.servidor.versao_do_banco, 6);
    assert.ok(r.aparelhos >= 2);
});

test('lista de contas: filtros, busca e ordem', async (t) => {
    const { s, adm, entrarAdmin } = await painel(t);
    await popular(s);
    const cookie = await entrarAdmin();
    const lista = async (q) => (await adm('GET', `/v1/admin/contas?${q}`, { cookie })).json;

    const todas = await lista('');
    assert.equal(todas.total, 2);
    assert.deepEqual(todas.contas.map((c) => c.anonima).sort(), [false, true]);

    const comEmail = await lista('filtro=com_email');
    assert.equal(comEmail.total, 1);
    assert.equal(comEmail.contas[0].email, 'ana@exemplo.com');
    assert.equal(comEmail.contas[0].mapas, 1);
    assert.equal(comEmail.contas[0].diarios, 2);
    assert.ok(comEmail.contas[0].bytes > 0);

    assert.equal((await lista('filtro=anonimas')).total, 1);
    const encerradas = await lista('filtro=encerradas');
    assert.equal(encerradas.total, 1);
    assert.equal(encerradas.contas[0].email, null);
    assert.equal(encerradas.contas[0].email_anterior, 'bia@exemplo.com');
    assert.equal(encerradas.contas[0].encerrada, true);

    assert.equal((await lista('busca=ANA')).total, 1);
    assert.equal((await lista(`busca=${comEmail.contas[0].id}`)).total, 1);
    assert.equal((await lista('busca=bia&filtro=encerradas')).total, 1);
    assert.equal((await lista('busca=%25')).total, 0); // "%" é letra, não curinga
    assert.equal((await lista('busca=_')).total, 0);
    assert.equal((await lista('busca=nao-existe')).total, 0);
    assert.equal((await lista('ordem=criada')).contas[0].anonima, true); // a anônima foi a última criada entre as ativas
    assert.equal((await lista('pagina=99')).pagina, 1);
    assert.equal((await lista('pagina=abc&filtro=xyz')).total, 2);
});

test('lista de contas pagina de 25 em 25', async (t) => {
    const { s, adm, entrarAdmin } = await painel(t);
    const agora = new Date(s.agora()).toISOString();
    const ins = s.app.db.prepare('INSERT INTO usuarios (email, criado_em, ultimo_acesso) VALUES (?, ?, ?)');
    for (let i = 0; i < 60; i++) ins.run(`u${i}@exemplo.com`, agora, agora);
    const cookie = await entrarAdmin();
    const p1 = (await adm('GET', '/v1/admin/contas?pagina=1', { cookie })).json;
    const p3 = (await adm('GET', '/v1/admin/contas?pagina=3', { cookie })).json;
    assert.deepEqual([p1.total, p1.paginas, p1.contas.length, p3.contas.length], [60, 3, 25, 10]);
});

test('abrir uma conta mostra o conteúdo e deixa registro; o conteúdo vai como dado, sem HTML', async (t) => {
    const { s, adm, entrarAdmin } = await painel(t);
    await popular(s);
    const cookie = await entrarAdmin();
    const ana = (await adm('GET', '/v1/admin/contas?filtro=com_email', { cookie })).json.contas[0];
    const r = await adm('GET', `/v1/admin/contas/${ana.id}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.email, 'ana@exemplo.com');
    assert.equal(r.json.perfil.dados.apelido, 'Ana');
    assert.equal(r.json.mapas.length, 1);
    assert.equal(r.json.mapas[0].dados.local.nome, 'São Paulo');
    assert.equal(r.json.diario.length, 2);
    assert.equal(r.json.diario.find((d) => d.id === 'd1').dados.nota, 'minha <b>nota</b> secreta');
    assert.equal(r.json.sessoes.length, 1);
    assert.match(r.cabecalhos['content-type'], /application\/json/);

    const acessos = (await adm('GET', '/v1/admin/acessos', { cookie })).json.acessos;
    assert.deepEqual(acessos.map((a) => a.acao), ['abriu_conta', 'entrou']);
    assert.equal(acessos[0].usuario_id, ana.id);
    assert.equal(acessos[0].admin_email, ADMIN);
    // a lista e a visão geral não contam como abrir conteúdo
    await adm('GET', '/v1/admin/resumo', { cookie });
    assert.equal((await adm('GET', '/v1/admin/acessos', { cookie })).json.acessos.length, 2);
});

test('conta que não existe dá 404 e não deixa registro', async (t) => {
    const { adm, entrarAdmin } = await painel(t);
    const cookie = await entrarAdmin();
    assert.equal((await adm('GET', '/v1/admin/contas/9999', { cookie })).status, 404);
    assert.equal((await adm('GET', '/v1/admin/contas/abc', { cookie })).status, 404);
    assert.equal((await adm('GET', '/v1/admin/contas/-1', { cookie })).status, 404);
    assert.deepEqual((await adm('GET', '/v1/admin/acessos', { cookie })).json.acessos.map((a) => a.acao), ['entrou']);
});

test('conta encerrada aparece com e-mail anterior, para o suporte', async (t) => {
    const { s, adm, entrarAdmin } = await painel(t);
    await popular(s);
    const cookie = await entrarAdmin();
    const bia = (await adm('GET', '/v1/admin/contas?filtro=encerradas', { cookie })).json.contas[0];
    const r = (await adm('GET', `/v1/admin/contas/${bia.id}`, { cookie })).json;
    assert.equal(r.encerrada, true);
    assert.equal(r.email_anterior, 'bia@exemplo.com');
    assert.equal(r.sessoes.length, 0);
});

test('os logs do servidor não carregam e-mail nem conteúdo do painel', async (t) => {
    const { s, adm, entrarAdmin } = await painel(t);
    await popular(s);
    const cookie = await entrarAdmin();
    const ana = (await adm('GET', '/v1/admin/contas?busca=ana', { cookie })).json.contas[0];
    await adm('GET', `/v1/admin/contas/${ana.id}`, { cookie });
    const texto = JSON.stringify(s.logs);
    assert.doesNotMatch(texto, /exemplo\.com|secreta|ana/i);
});

test('a limpeza apaga as sessões do painel vencidas', async (t) => {
    const { s, entrarAdmin } = await painel(t);
    await entrarAdmin();
    s.avancar(13 * 60 * 60 * 1000);
    s.app.limpar();
    assert.equal(s.app.db.prepare('SELECT COUNT(*) AS n FROM admin_sessoes').get().n, 0);
});
