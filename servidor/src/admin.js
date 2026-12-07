import { createHash, randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { ADMIN_ACESSOS_LISTA, ADMIN_MAX_MS, ADMIN_MAX_SESSOES, ADMIN_OCIOSA_MS, ADMIN_PAGINA } from './config.js';
import { ErroHttp } from './http.js';

const sha256 = (t) => createHash('sha256').update(t).digest('hex');
const iso = (ms) => new Date(ms).toISOString();
const DIA = 24 * 60 * 60 * 1000;
/** O Brasil não tem horário de verão desde 2019: os "dias" do painel são os de Brasília (UTC-3). */
const FUSO_MS = 3 * 60 * 60 * 1000;
const diaDe = (ms) => iso(ms - FUSO_MS).slice(0, 10);
const FILTROS = {
    todas: 'u.desativada_em IS NULL',
    com_email: 'u.desativada_em IS NULL AND u.email IS NOT NULL',
    anonimas: 'u.desativada_em IS NULL AND u.email IS NULL',
    encerradas: 'u.desativada_em IS NOT NULL',
};
const COM_CONTAGENS = `
    u.id, u.email, u.email_anterior, u.criado_em, u.ultimo_acesso, u.desativada_em, (u.chave_hash IS NOT NULL) AS tem_chave,
    (SELECT COUNT(*) FROM itens i WHERE i.usuario_id = u.id AND i.tipo = 'diario' AND i.apagado = 0) AS diarios,
    (SELECT COUNT(*) FROM itens i WHERE i.usuario_id = u.id AND i.tipo = 'mapa' AND i.apagado = 0) AS mapas,
    (SELECT COALESCE(SUM(LENGTH(CAST(i.dados AS BLOB)) + LENGTH(i.id) + 64), 0) FROM itens i WHERE i.usuario_id = u.id) AS bytes,
    (SELECT COUNT(*) FROM sessao_contas sc WHERE sc.usuario_id = u.id) AS aparelhos`;

/**
 * Painel de administração: números do servidor, lista de contas e o conteúdo de cada uma (só leitura).
 * Entrar exige o código por e-mail do administrador; abrir o conteúdo de uma conta fica registrado.
 */
export function criarAdmin({ db, config, relogio, auth }) {
    const um = (sql, ...p) => db.prepare(sql).get(...p);
    const todos = (sql, ...p) => db.prepare(sql).all(...p);
    const chaveCodigo = (email) => `admin:${email}`;

    function registrar(email, acao, usuarioId = null) {
        db.prepare('INSERT INTO admin_acessos (quando, admin_email, acao, usuario_id) VALUES (?, ?, ?, ?)').run(iso(relogio()), email, acao, usuarioId);
    }

    function tamanhoBanco() {
        if (config.caminhoBanco === ':memory:') return 0;
        let t = 0;
        for (const sufixo of ['', '-wal']) {
            try { t += statSync(config.caminhoBanco + sufixo).size; } catch { /* sem o arquivo */ }
        }
        return t;
    }

    return {
        /** Código para o e-mail do administrador. Outro e-mail: não faz nada (a resposta de fora é a mesma). -> código ou null */
        novoCodigo(email) {
            if (email !== config.admin.email) return null;
            return auth.novoCodigo(chaveCodigo(email));
        },

        /** Confere o código e abre uma sessão. -> { token } ou null */
        entrar(email, codigo) {
            if (email !== config.admin.email) return null;
            if (!auth.verificarCodigo(chaveCodigo(email), codigo)) return null;
            const agora = iso(relogio());
            const token = randomBytes(32).toString('base64url');
            db.prepare('INSERT INTO admin_sessoes (id, token_hash, email, criada_em, ultimo_uso) VALUES (?, ?, ?, ?, ?)').run(
                randomBytes(8).toString('hex'), sha256(token), email, agora, agora,
            );
            db.prepare(
                'DELETE FROM admin_sessoes WHERE id NOT IN (SELECT id FROM admin_sessoes ORDER BY ultimo_uso DESC, criada_em DESC LIMIT ?)',
            ).run(ADMIN_MAX_SESSOES);
            registrar(email, 'entrou');
            return { token };
        },

        /** Sessão do cookie, ou null. Vence por 12 h sem uso ou 7 dias de idade, e só vale se o e-mail ainda é o do administrador. */
        sessaoDoToken(token) {
            if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
            const s = um('SELECT id, email, criada_em, ultimo_uso FROM admin_sessoes WHERE token_hash = ?', sha256(token));
            if (!s) return null;
            const agora = relogio();
            if (s.email !== config.admin.email || agora - Date.parse(s.ultimo_uso) > ADMIN_OCIOSA_MS || agora - Date.parse(s.criada_em) > ADMIN_MAX_MS) {
                db.prepare('DELETE FROM admin_sessoes WHERE id = ?').run(s.id);
                return null;
            }
            if (agora - Date.parse(s.ultimo_uso) > 5 * 60 * 1000) db.prepare('UPDATE admin_sessoes SET ultimo_uso = ? WHERE id = ?').run(iso(agora), s.id);
            return { id: s.id, email: s.email };
        },

        sair(sessao) {
            db.prepare('DELETE FROM admin_sessoes WHERE id = ?').run(sessao.id);
            registrar(sessao.email, 'saiu');
        },

        /** Sessões vencidas saem do banco. */
        limpar() {
            const agora = relogio();
            db.prepare('DELETE FROM admin_sessoes WHERE ultimo_uso < ? OR criada_em < ?').run(iso(agora - ADMIN_OCIOSA_MS), iso(agora - ADMIN_MAX_MS));
        },

        resumo() {
            const agora = relogio();
            const desde = (ms) => iso(agora - ms);
            const n = (sql, ...p) => um(sql, ...p).n;
            const contas = um(
                `SELECT COUNT(*) AS total,
                        SUM(email IS NOT NULL) AS com_email,
                        SUM(email IS NULL) AS anonimas
                 FROM usuarios WHERE desativada_em IS NULL`,
            );
            const criadas = (ms) => n('SELECT COUNT(*) AS n FROM usuarios WHERE criado_em >= ?', desde(ms));
            const ativas = (ms) => n('SELECT COUNT(*) AS n FROM usuarios WHERE desativada_em IS NULL AND ultimo_acesso >= ?', desde(ms));
            const itens = (tipo) => n("SELECT COUNT(*) AS n FROM itens WHERE tipo = ? AND apagado = 0", tipo);

            const hoje = diaDe(agora);
            const dias = Array.from({ length: 30 }, (_, i) => diaDe(agora - (29 - i) * DIA));
            const porDia = new Map(
                todos("SELECT date(criado_em, '-3 hours') AS d, COUNT(*) AS n FROM usuarios WHERE criado_em >= ? GROUP BY d", iso(agora - 31 * DIA))
                    .map((r) => [r.d, r.n]),
            );
            return {
                gerado_em: iso(agora),
                contas: {
                    total: contas.total || 0,
                    com_email: contas.com_email || 0,
                    anonimas: contas.anonimas || 0,
                    encerradas: n('SELECT COUNT(*) AS n FROM usuarios WHERE desativada_em IS NOT NULL'),
                    com_registros: n('SELECT COUNT(DISTINCT usuario_id) AS n FROM itens i JOIN usuarios u ON u.id = i.usuario_id WHERE i.apagado = 0 AND u.desativada_em IS NULL'),
                    criadas_hoje: n('SELECT COUNT(*) AS n FROM usuarios WHERE criado_em >= ?', iso(Date.parse(`${hoje}T00:00:00Z`) + FUSO_MS)),
                    criadas_7d: criadas(7 * DIA),
                    criadas_30d: criadas(30 * DIA),
                    ativas_1d: ativas(DIA),
                    ativas_7d: ativas(7 * DIA),
                    ativas_30d: ativas(30 * DIA),
                },
                conteudo: {
                    mapas: itens('mapa'),
                    diario: itens('diario'),
                    perfis: itens('perfil'),
                    bytes: um('SELECT COALESCE(SUM(LENGTH(CAST(dados AS BLOB)) + LENGTH(id) + 64), 0) AS b FROM itens').b,
                },
                aparelhos: n('SELECT COUNT(*) AS n FROM sessoes'),
                servidor: {
                    no_ar_s: Math.round(process.uptime()),
                    banco_bytes: tamanhoBanco(),
                    versao_do_banco: um('PRAGMA user_version').user_version,
                    memoria_bytes: process.memoryUsage().rss,
                    node: process.version,
                },
                criadas_por_dia: dias.map((d) => ({ dia: d, n: porDia.get(d) || 0 })),
            };
        },

        contas({ busca, filtro, ordem, pagina }) {
            const quando = FILTROS[filtro] || FILTROS.todas;
            const where = [quando];
            const params = [];
            const termo = typeof busca === 'string' ? busca.trim().slice(0, 80) : '';
            if (termo) {
                if (/^\d{1,9}$/.test(termo)) {
                    where.push('u.id = ?');
                    params.push(Number(termo));
                } else {
                    // % e _ digitados são letras comuns, não curingas
                    const like = `%${termo.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
                    where.push("(LOWER(u.email) LIKE ? ESCAPE '\\' OR LOWER(u.email_anterior) LIKE ? ESCAPE '\\')");
                    params.push(like, like);
                }
            }
            const cond = where.join(' AND ');
            const total = um(`SELECT COUNT(*) AS n FROM usuarios u WHERE ${cond}`, ...params).n;
            const paginas = Math.max(1, Math.ceil(total / ADMIN_PAGINA));
            const atual = Math.min(Math.max(1, Number.isInteger(Number(pagina)) ? Number(pagina) : 1), paginas);
            const ordenar = ordem === 'criada' ? 'u.criado_em DESC' : 'u.ultimo_acesso DESC';
            const linhas = todos(
                `SELECT ${COM_CONTAGENS} FROM usuarios u WHERE ${cond} ORDER BY ${ordenar}, u.id DESC LIMIT ? OFFSET ?`,
                ...params, ADMIN_PAGINA, (atual - 1) * ADMIN_PAGINA,
            );
            return { total, pagina: atual, paginas, contas: linhas.map(paraConta) };
        },

        /** Conta com tudo o que ela guardou. Fica registrado quem abriu e quando. */
        conta(id, adminEmail) {
            const u = um(`SELECT ${COM_CONTAGENS} FROM usuarios u WHERE u.id = ?`, id);
            if (!u) throw new ErroHttp(404, 'nao_encontrado');
            registrar(adminEmail, 'abriu_conta', id);
            const itens = todos('SELECT tipo, id, dados, atualizado_em, apagado FROM itens WHERE usuario_id = ? ORDER BY atualizado_em DESC', id);
            const dados = (r) => ({ id: r.id, atualizado_em: r.atualizado_em, dados: JSON.parse(r.dados) });
            const vivos = (tipo) => itens.filter((r) => r.tipo === tipo && !r.apagado).map(dados);
            return {
                ...paraConta(u),
                perfil: vivos('perfil')[0] || null,
                mapas: vivos('mapa'),
                diario: vivos('diario'),
                apagados: itens.filter((r) => r.apagado).length,
                sessoes: todos(
                    `SELECT s.aparelho, s.criada_em, s.ultimo_uso FROM sessoes s JOIN sessao_contas sc ON sc.sessao_id = s.id
                     WHERE sc.usuario_id = ? ORDER BY s.ultimo_uso DESC`,
                    id,
                ),
            };
        },

        acessos() {
            return { acessos: todos('SELECT id, quando, admin_email, acao, usuario_id FROM admin_acessos ORDER BY id DESC LIMIT ?', ADMIN_ACESSOS_LISTA) };
        },
    };
}

function paraConta(r) {
    return {
        id: r.id,
        email: r.email,
        email_anterior: r.email_anterior,
        anonima: r.email === null && r.desativada_em === null,
        encerrada: r.desativada_em !== null,
        encerrada_em: r.desativada_em,
        criado_em: r.criado_em,
        ultimo_acesso: r.ultimo_acesso,
        tem_chave: !!r.tem_chave,
        diarios: r.diarios,
        mapas: r.mapas,
        bytes: r.bytes,
        aparelhos: r.aparelhos,
    };
}
