/* Painel do Aeon. Sem biblioteca: tudo é montado com textContent, então nada do que as pessoas escreveram vira HTML. */
(() => {
    'use strict';

    const raiz = document.getElementById('app');
    const CARTAS = window.CARTAS || [];

    /* ---------- utilidades ---------- */

    function h(tag, props, ...filhos) {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(props || {})) {
            if (v === false || v === null || v === undefined) continue;
            if (k === 'class') el.className = v;
            else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
            else if (v === true) el.setAttribute(k, '');
            else el.setAttribute(k, v);
        }
        for (const f of filhos.flat(Infinity)) {
            if (f === null || f === undefined || f === false) continue;
            el.append(f.nodeType ? f : document.createTextNode(String(f)));
        }
        return el;
    }

    function svg(tag, props, ...filhos) {
        const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [k, v] of Object.entries(props || {})) el.setAttribute(k, v);
        for (const f of filhos) if (f) el.append(f.nodeType ? f : document.createTextNode(String(f)));
        return el;
    }

    async function api(metodo, caminho, corpo) {
        const r = await fetch(caminho, {
            method: metodo,
            headers: corpo ? { 'Content-Type': 'application/json' } : {},
            body: corpo ? JSON.stringify(corpo) : undefined,
            credentials: 'same-origin',
        });
        let json = null;
        try { json = await r.json(); } catch { /* sem corpo */ }
        if (!r.ok) {
            const e = new Error((json && json.erro) || 'erro');
            e.status = r.status;
            throw e;
        }
        return json;
    }

    const FUSO = 'America/Sao_Paulo';
    const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: FUSO, dateStyle: 'short', timeStyle: 'short' }) : '');
    const dataCurta = (iso) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit' });
    const numero = (n) => Number(n || 0).toLocaleString('pt-BR');

    function bytes(n) {
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} KB`;
        return `${(n / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
    }

    function haQuanto(iso) {
        const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
        if (s < 90) return 'agora';
        if (s < 3600) return `há ${Math.round(s / 60)} min`;
        if (s < 86400) return `há ${Math.round(s / 3600)} h`;
        const d = Math.round(s / 86400);
        return d === 1 ? 'há 1 dia' : `há ${d} dias`;
    }

    function duracao(s) {
        if (s < 3600) return `${Math.floor(s / 60)} min`;
        if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
        return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
    }

    const nomeCarta = (order) => CARTAS[order] || `Carta ${order}`;

    /* ---------- estado e roteamento ---------- */

    let eu = null;
    const lista = { busca: '', filtro: 'todas', ordem: 'acesso', pagina: 1 };

    function titulo(t) {
        document.title = `${t} · Aeon painel`;
    }

    function montar(...filhos) {
        raiz.replaceChildren(...filhos.flat(Infinity).filter(Boolean));
    }

    async function iniciar() {
        try {
            eu = await api('GET', '/v1/admin/eu');
        } catch (e) {
            if (e.status !== 401) return montar(h('main', null, h('p', { class: 'erro' }, 'Não consegui falar com o servidor. Tente de novo em instantes.')));
            eu = null;
        }
        rotear();
    }

    window.addEventListener('hashchange', rotear);

    function rotear() {
        if (!eu) return telaEntrada();
        const [, secao, id] = (location.hash || '#/').split('/');
        if (secao === 'contas' && id) return telaConta(Number(id));
        if (secao === 'contas') return telaContas();
        if (secao === 'acessos') return telaAcessos();
        return telaResumo();
    }

    function casca(ativo, conteudo) {
        const link = (href, id, texto) => h('a', { href, 'aria-current': ativo === id ? 'page' : false }, texto);
        return [
            h('header', { class: 'topo' },
                h('div', { class: 'marca' }, 'AEON', h('small', null, 'painel')),
                h('nav', { class: 'menu', 'aria-label': 'Seções' }, link('#/', 'resumo', 'Visão geral'), link('#/contas', 'contas', 'Contas'), link('#/acessos', 'acessos', 'Acessos')),
                h('div', { class: 'quem' }, h('span', null, eu.email), h('button', { class: 'botao leve', onclick: sair }, 'Sair'))),
            h('main', null, conteudo),
        ];
    }

    async function sair() {
        try { await api('POST', '/v1/admin/auth/sair'); } catch { /* o cookie some do mesmo jeito se a sessão já não valia */ }
        eu = null;
        location.hash = '';
        rotear();
    }

    /** Pedidos do painel: 401 devolve para a tela de entrada. */
    async function carregar(caminho) {
        try {
            return await api('GET', caminho);
        } catch (e) {
            if (e.status === 401) {
                eu = null;
                telaEntrada('A sessão acabou. Entre de novo.');
                return null;
            }
            throw e;
        }
    }

    function falhou(e) {
        return h('p', { class: 'erro' }, e && e.status === 404 ? 'Não encontrei.' : e && e.status === 429 ? 'Muitos pedidos seguidos. Espere um pouco.' : 'Não deu para carregar. Tente de novo.');
    }

    /* ---------- entrada (código por e-mail) ---------- */

    function telaEntrada(aviso) {
        titulo('Entrar');
        let email = '';
        const caixa = h('div');

        function passoEmail(erro) {
            const campo = h('input', { type: 'email', autocomplete: 'email', required: true, value: email, 'aria-label': 'E-mail' });
            const botao = h('button', { class: 'botao principal', type: 'submit' }, 'Receber código');
            const msg = h('p', { class: 'erro', role: 'alert' }, erro || '');
            if (!erro) msg.hidden = true;
            const form = h('form', {
                onsubmit: async (ev) => {
                    ev.preventDefault();
                    email = campo.value.trim();
                    botao.disabled = true;
                    try {
                        await api('POST', '/v1/admin/auth/pedir', { email });
                        passoCodigo();
                    } catch (e) {
                        passoEmail(e.status === 429 ? 'Muitos pedidos. Tente de novo mais tarde.' : 'Confira o e-mail.');
                    }
                },
            },
            aviso ? h('p', { class: 'aviso' }, aviso) : null,
            h('label', { class: 'campo' }, h('span', null, 'E-mail do administrador'), campo),
            msg, botao);
            caixa.replaceChildren(form);
            campo.focus();
        }

        function passoCodigo(erro) {
            const campo = h('input', { class: 'codigo', type: 'text', inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: '6', autocomplete: 'one-time-code', required: true, 'aria-label': 'Código de 6 dígitos' });
            const botao = h('button', { class: 'botao principal', type: 'submit' }, 'Entrar');
            const msg = h('p', { class: 'erro', role: 'alert' }, erro || '');
            if (!erro) msg.hidden = true;
            const form = h('form', {
                onsubmit: async (ev) => {
                    ev.preventDefault();
                    botao.disabled = true;
                    try {
                        await api('POST', '/v1/admin/auth/confirmar', { email, codigo: campo.value.trim() });
                        eu = await api('GET', '/v1/admin/eu');
                        rotear();
                    } catch (e) {
                        passoCodigo(e.status === 429 ? 'Muitas tentativas. Espere um pouco.' : 'Código inválido ou vencido.');
                    }
                },
            },
            h('p', { class: 'aviso' }, 'Se este e-mail for o do painel, o código chega em instantes. Ele vale por 10 minutos.'),
            h('label', { class: 'campo' }, h('span', null, 'Código'), campo),
            msg, botao,
            h('p', { class: 'nota' }, h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); passoEmail(); } }, 'Usar outro e-mail')));
            caixa.replaceChildren(form);
            campo.focus();
        }

        montar(h('div', { class: 'entrada' }, h('span', { class: 'marca' }, 'AEON'), caixa));
        passoEmail();
    }

    /* ---------- visão geral ---------- */

    async function telaResumo() {
        titulo('Visão geral');
        montar(casca('resumo', h('p', { class: 'sub' }, 'Carregando...')));
        let r;
        try {
            r = await carregar('/v1/admin/resumo');
        } catch (e) {
            return montar(casca('resumo', falhou(e)));
        }
        if (!r) return;
        const c = r.contas;
        const cartao = (n, rotulo) => h('div', { class: 'cartao' }, h('div', { class: 'n' }, n), h('div', { class: 'r' }, rotulo));
        montar(casca('resumo', [
            h('h1', null, 'Visão geral'),
            h('p', { class: 'sub' }, `Atualizado às ${dataHora(r.gerado_em)}. `, h('a', { href: '#/', onclick: (ev) => { ev.preventDefault(); telaResumo(); } }, 'Atualizar')),

            h('h2', null, 'Contas'),
            h('div', { class: 'grade' },
                cartao(numero(c.total), 'contas ativas'),
                cartao(numero(c.com_email), 'com e-mail'),
                cartao(numero(c.anonimas), 'anônimas'),
                cartao(numero(c.encerradas), 'encerradas'),
                cartao(numero(c.com_registros), 'com registros guardados')),

            h('h2', null, 'Movimento'),
            h('div', { class: 'grade' },
                cartao(numero(c.criadas_hoje), 'criadas hoje'),
                cartao(numero(c.criadas_7d), 'criadas em 7 dias'),
                cartao(numero(c.criadas_30d), 'criadas em 30 dias'),
                cartao(numero(c.ativas_1d), 'ativas em 24 h'),
                cartao(numero(c.ativas_7d), 'ativas em 7 dias'),
                cartao(numero(c.ativas_30d), 'ativas em 30 dias')),
            h('div', { class: 'caixa', style: 'margin-top:12px' },
                h('div', { class: 'r' }, 'Contas criadas por dia, nos últimos 30 dias'),
                grafico(r.criadas_por_dia),
                h('p', { class: 'nota' }, 'Conta anônima que ninguém usou por 7 dias é apagada pela limpeza e não entra nesta conta.')),

            h('h2', null, 'Conteúdo'),
            h('div', { class: 'grade' },
                cartao(numero(r.conteudo.mapas), 'mapas'),
                cartao(numero(r.conteudo.diario), 'entradas do diário'),
                cartao(numero(r.aparelhos), 'aparelhos conectados'),
                cartao(bytes(r.conteudo.bytes), 'de registros guardados')),

            h('h2', null, 'Servidor'),
            h('div', { class: 'caixa' }, h('dl', { class: 'servidor' },
                par('No ar há', duracao(r.servidor.no_ar_s)),
                par('Arquivo do banco', bytes(r.servidor.banco_bytes)),
                par('Versão do banco', `migração ${r.servidor.versao_do_banco}`),
                par('Memória', bytes(r.servidor.memoria_bytes)),
                par('Node', r.servidor.node))),
        ]));
    }

    const par = (dt, dd) => [h('div', null, h('dt', null, dt), h('dd', null, dd))];

    function grafico(dias) {
        const L = 600, A = 150, base = 120, topo = 14;
        const max = Math.max(1, ...dias.map((d) => d.n));
        const largura = L / dias.length;
        const raizSvg = svg('svg', { class: 'grafico', viewBox: `0 0 ${L} ${A}`, role: 'img', 'aria-label': `Contas criadas por dia, de ${dataCurta(`${dias[0].dia}T12:00:00Z`)} a ${dataCurta(`${dias[dias.length - 1].dia}T12:00:00Z`)}` });
        raizSvg.append(svg('line', { x1: 0, y1: base, x2: L, y2: base }));
        dias.forEach((d, i) => {
            const alt = (d.n / max) * (base - topo);
            const barra = svg('rect', { x: i * largura + 2, y: base - alt, width: Math.max(1, largura - 4), height: Math.max(d.n ? 2 : 0, alt), rx: 2 }, svg('title', {}, `${dataCurta(`${d.dia}T12:00:00Z`)}: ${d.n}`));
            raizSvg.append(barra);
        });
        raizSvg.append(svg('text', { x: 0, y: A - 6 }, dataCurta(`${dias[0].dia}T12:00:00Z`)));
        raizSvg.append(svg('text', { x: L, y: A - 6, 'text-anchor': 'end' }, 'hoje'));
        raizSvg.append(svg('text', { x: L, y: 10, 'text-anchor': 'end' }, `máx. ${max} por dia`));
        return raizSvg;
    }

    /* ---------- contas ---------- */

    const seloConta = (c) => (c.encerrada ? h('span', { class: 'selo encerrada' }, 'Encerrada') : c.anonima ? h('span', { class: 'selo' }, 'Anônima') : h('span', { class: 'selo email' }, 'Com e-mail'));
    const rotuloConta = (c) => (c.email || (c.encerrada && c.email_anterior) || 'Sem e-mail');

    let temporizador;

    async function telaContas() {
        titulo('Contas');
        const busca = h('input', { type: 'search', placeholder: 'Buscar por e-mail ou número da conta', value: lista.busca, 'aria-label': 'Buscar contas' });
        const filtro = h('select', { 'aria-label': 'Filtro' },
            ...[['todas', 'Todas as ativas'], ['com_email', 'Com e-mail'], ['anonimas', 'Anônimas'], ['encerradas', 'Encerradas']].map(([v, t]) => h('option', { value: v, selected: lista.filtro === v }, t)));
        const ordem = h('select', { 'aria-label': 'Ordem' },
            ...[['acesso', 'Último acesso'], ['criada', 'Mais novas']].map(([v, t]) => h('option', { value: v, selected: lista.ordem === v }, t)));
        const area = h('div');
        montar(casca('contas', [h('h1', null, 'Contas'), h('p', { class: 'sub' }, 'Abrir uma conta mostra o diário e os mapas dela, e fica registrado em Acessos.'), h('div', { class: 'barra' }, busca, filtro, ordem), area]));

        async function atualizar() {
            const q = new URLSearchParams({ busca: lista.busca, filtro: lista.filtro, ordem: lista.ordem, pagina: String(lista.pagina) });
            let r;
            try {
                r = await carregar(`/v1/admin/contas?${q}`);
            } catch (e) {
                return area.replaceChildren(falhou(e));
            }
            if (!r) return;
            lista.pagina = r.pagina;
            const cabeca = h('tr', null, ['Conta', 'Situação', 'Criada', 'Último acesso'].map((t) => h('th', null, t)), ['Mapas', 'Diário', 'Espaço', 'Aparelhos'].map((t) => h('th', { class: 'num' }, t)));
            const linhas = r.contas.map((c) =>
                h('tr', { class: 'clicavel', onclick: () => { location.hash = `#/contas/${c.id}`; } },
                    h('td', null, h('a', { href: `#/contas/${c.id}`, onclick: (ev) => ev.stopPropagation() }, `#${c.id}`), '  ', rotuloConta(c)),
                    h('td', null, seloConta(c)),
                    h('td', null, dataHora(c.criado_em)),
                    h('td', null, haQuanto(c.ultimo_acesso)),
                    h('td', { class: 'num' }, numero(c.mapas)),
                    h('td', { class: 'num' }, numero(c.diarios)),
                    h('td', { class: 'num' }, bytes(c.bytes)),
                    h('td', { class: 'num' }, numero(c.aparelhos))));
            area.replaceChildren(
                r.contas.length ? h('div', { class: 'rolagem' }, h('table', null, h('thead', null, cabeca), h('tbody', null, linhas))) : h('div', { class: 'rolagem' }, h('p', { class: 'vazio' }, 'Nenhuma conta encontrada.')),
                h('div', { class: 'paginacao' },
                    h('button', { class: 'botao', disabled: r.pagina <= 1, onclick: () => { lista.pagina -= 1; atualizar(); } }, 'Anterior'),
                    h('span', null, `Página ${r.pagina} de ${r.paginas} · ${numero(r.total)} ${r.total === 1 ? 'conta' : 'contas'}`),
                    h('button', { class: 'botao', disabled: r.pagina >= r.paginas, onclick: () => { lista.pagina += 1; atualizar(); } }, 'Próxima')));
        }

        busca.addEventListener('input', () => {
            clearTimeout(temporizador);
            temporizador = setTimeout(() => { lista.busca = busca.value; lista.pagina = 1; atualizar(); }, 300);
        });
        filtro.addEventListener('change', () => { lista.filtro = filtro.value; lista.pagina = 1; atualizar(); });
        ordem.addEventListener('change', () => { lista.ordem = ordem.value; lista.pagina = 1; atualizar(); });
        atualizar();
    }

    /* ---------- uma conta ---------- */

    /** Mostra qualquer objeto como lista de campos. Texto fica como texto; o resto, como JSON legível. */
    function campos(obj, ignorar = []) {
        const dl = h('dl', { class: 'campos' });
        for (const [k, v] of Object.entries(obj)) {
            if (ignorar.includes(k) || v === null || v === undefined || v === '') continue;
            dl.append(h('dt', null, k), h('dd', null, typeof v === 'object' ? h('pre', null, JSON.stringify(v, null, 2)) : String(v)));
        }
        return dl;
    }

    const quandoDe = (iso) => dataHora(iso);

    function itemMapa(m) {
        const d = m.dados || {};
        const local = d.local && d.local.nome;
        return h('details', { class: 'item' },
            h('summary', null, h('span', { class: 'titulo' }, d.rotulo || 'Mapa'), d.principal ? h('span', { class: 'selo' }, 'principal') : null,
                h('span', { class: 'quando' }, [d.data, d.hora, local].filter(Boolean).join(' · '))),
            h('div', { class: 'corpo' }, campos(d), h('p', { class: 'nota' }, `Atualizado em ${quandoDe(m.atualizado_em)}`)));
    }

    function itemDiario(e) {
        const d = e.dados || {};
        const cartas = Array.isArray(d.cartas) ? d.cartas.map((c) => (c.pos ? `${c.pos}: ` : '') + nomeCarta(c.order)).join(', ') : '';
        const resumo = (d.nota || '').replace(/\s+/g, ' ').slice(0, 90);
        return h('details', { class: 'item' },
            h('summary', null, h('span', { class: 'titulo' }, d.tipo || 'entrada'), h('span', { class: 'quando' }, quandoDe(d.t || e.atualizado_em)), resumo ? h('span', null, resumo) : null),
            h('div', { class: 'corpo' },
                cartas ? h('p', { class: 'nota-texto' }, `Cartas: ${cartas}`) : null,
                d.pergunta ? h('p', { class: 'nota-texto' }, `Pergunta: ${d.pergunta}`) : null,
                d.nota ? h('p', { class: 'nota-texto' }, d.nota) : null,
                campos(d, ['nota', 'pergunta', 'cartas']),
                h('p', { class: 'nota' }, `Atualizado em ${quandoDe(e.atualizado_em)}`)));
    }

    async function telaConta(id) {
        titulo(`Conta #${id}`);
        montar(casca('contas', h('p', { class: 'sub' }, 'Carregando...')));
        let c;
        try {
            c = await carregar(`/v1/admin/contas/${id}`);
        } catch (e) {
            return montar(casca('contas', [h('p', null, h('a', { href: '#/contas' }, '← Contas')), falhou(e)]));
        }
        if (!c) return;
        const fato = (dt, dd) => h('div', null, h('dt', null, dt), h('dd', null, dd));
        montar(casca('contas', [
            h('p', null, h('a', { href: '#/contas' }, '← Contas')),
            h('h1', null, `Conta #${c.id}`, ' ', seloConta(c)),
            h('p', { class: 'sub' }, 'Você abriu o conteúdo desta conta. Isso ficou registrado em Acessos.'),
            h('dl', { class: 'fatos' },
                fato(c.encerrada ? 'E-mail anterior' : 'E-mail', rotuloConta(c)),
                fato('Criada em', dataHora(c.criado_em)),
                fato('Último acesso', `${dataHora(c.ultimo_acesso)} (${haQuanto(c.ultimo_acesso)})`),
                c.encerrada ? fato('Encerrada em', dataHora(c.encerrada_em)) : null,
                fato('Chave de recuperação', c.tem_chave ? 'gerada' : 'não tem'),
                fato('Aparelhos', numero(c.aparelhos)),
                fato('Espaço', bytes(c.bytes)),
                fato('Itens apagados pela pessoa', numero(c.apagados))),

            h('h2', null, 'Aparelhos'),
            c.sessoes.length
                ? h('div', { class: 'rolagem' }, h('table', null, h('thead', null, h('tr', null, ['Aparelho', 'Conectado em', 'Último uso'].map((t) => h('th', null, t)))),
                    h('tbody', null, c.sessoes.map((s) => h('tr', null, h('td', null, s.aparelho), h('td', null, dataHora(s.criada_em)), h('td', null, haQuanto(s.ultimo_uso)))))))
                : h('p', { class: 'nota' }, 'Nenhum aparelho conectado.'),

            h('h2', null, 'Perfil'),
            c.perfil ? h('div', { class: 'caixa' }, campos(c.perfil.dados)) : h('p', { class: 'nota' }, 'Sem perfil guardado.'),

            h('h2', null, `Mapas (${c.mapas.length})`),
            c.mapas.length ? c.mapas.map(itemMapa) : h('p', { class: 'nota' }, 'Nenhum mapa.'),

            h('h2', null, `Diário (${c.diario.length})`),
            c.diario.length ? c.diario.map(itemDiario) : h('p', { class: 'nota' }, 'Nenhuma entrada.'),
        ]));
    }

    /* ---------- acessos ---------- */

    const ACOES = { entrou: 'Entrou no painel', saiu: 'Saiu do painel', abriu_conta: 'Abriu o conteúdo da conta' };

    async function telaAcessos() {
        titulo('Acessos');
        montar(casca('acessos', h('p', { class: 'sub' }, 'Carregando...')));
        let r;
        try {
            r = await carregar('/v1/admin/acessos');
        } catch (e) {
            return montar(casca('acessos', falhou(e)));
        }
        if (!r) return;
        montar(casca('acessos', [
            h('h1', null, 'Acessos'),
            h('p', { class: 'sub' }, 'Quem entrou no painel e quem abriu o conteúdo de cada conta. Mostra os últimos 200 registros.'),
            r.acessos.length
                ? h('div', { class: 'rolagem' }, h('table', null, h('thead', null, h('tr', null, ['Quando', 'Quem', 'O que fez', 'Conta'].map((t) => h('th', null, t)))),
                    h('tbody', null, r.acessos.map((a) => h('tr', null,
                        h('td', null, dataHora(a.quando)), h('td', null, a.admin_email), h('td', null, ACOES[a.acao] || a.acao),
                        h('td', null, a.usuario_id ? h('a', { href: `#/contas/${a.usuario_id}` }, `#${a.usuario_id}`) : ''))))))
                : h('div', { class: 'rolagem' }, h('p', { class: 'vazio' }, 'Nenhum registro ainda.')),
        ]));
    }

    iniciar();
})();
