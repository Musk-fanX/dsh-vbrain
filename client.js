/* dsh-brain client:
 * 1) a status lamp under the composer reflecting the resident encoder's state,
 *    and putting it to sleep after the window stays hidden for a while;
 * 2) a centered confirm modal for writes into the second brain — the Host tool
 *    parks the write in a pending queue, this overlay asks, and only an explicit
 *    click lets the write through. */
window.__ModuleLoader__.load({
  id: '@local/dsh-brain',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState, useCallback, useRef, useLayoutEffect } = React;

    const STATES = {
      dormant: { color: 'var(--dsw-alias-state-idle-primary)', text: '第二大脑 · 休眠', animate: false },
      starting: { color: 'var(--dsw-alias-state-warn-primary)', text: '第二大脑 · 加载模型', animate: true },
      ready: { color: 'var(--dsw-alias-state-success-primary)', text: '第二大脑 · 就绪', animate: false },
      remote: { color: 'var(--dsw-alias-state-success-primary)', text: '第二大脑 · 云端', animate: false },
      offline: { color: 'var(--dsw-alias-state-error-primary)', text: '第二大脑 · 未响应', animate: false },
      unknown: { color: 'var(--dsw-alias-state-idle-primary)', text: '第二大脑', animate: false },
    };

    const SIZE = 6;
    const HIDE_BEFORE_SLEEP_MS = 30000;
    const POLL_MS = 1000;
    const KEYFRAMES = '@keyframes dshBrainPulse{0%{opacity:1}50%{opacity:.35}100%{opacity:1}}';
const CHIP_CSS = '.dsh-brain-chip{box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;padding:0 8px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-tertiary);font:inherit;font-size:10px;line-height:1;white-space:nowrap;background:0 0;border:none;cursor:pointer}'
  + '.dsh-brain-chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}';

    /* ------------------------------------------------------------ lamp */

    // 账号闸门：没有有效 token 时挡住整页，先登录或注册
    const passwordIssue = (value) => {
      const pw = String(value ?? '');
      if (pw.length < 10) return '密码至少 10 位';
      const kinds = [/[0-9]/, /[A-Z]/, /[a-z]/, /[^A-Za-z0-9]/].filter((re) => re.test(pw)).length;
      if (kinds < 3) return '需包含数字、大写、小写、符号中的至少三类';
      return '';
    };

    const maskPhoneLocal = (phone) => {
      const digits = String(phone ?? '').replace(/\D/g, '');
      return digits.length === 11 ? digits.slice(0, 3) + '****' + digits.slice(7) : '';
    };

    // 账号面板：点头像打开，显示当前登录与用量，可退出
    // 账号设置卡：放在插件设置页里
    function AccountSettings() {
      const [info, setInfo] = useState(null);
      const [busy, setBusy] = useState(false);
      const [confirming, setConfirming] = useState(false);

      const pull = useCallback(async () => {
        try {
          const response = await fetch('/dsh-brain/account', { cache: 'no-store' });
          setInfo(await response.json());
        } catch {
          setInfo({ ok: false, note: '读取失败' });
        }
      }, []);

      useEffect(() => { pull(); }, [pull]);

      const logout = async () => {
        setBusy(true);
        try {
          await fetch('/dsh-brain/account/logout', { method: 'POST', cache: 'no-store' });
          window.location.reload();
        } finally {
          setBusy(false);
        }
      };

      const toggle = async () => {
        const next = !info?.disabled;
        try {
          await fetch('/dsh-brain/account/enable', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ disabled: next }),
          });
        } catch {
          /* 忽略 */
        }
        pull();
      };

      const mb = (bytes) => (Number(bytes ?? 0) / 1024 / 1024).toFixed(1) + ' MB';
      const row = (label, value) => h('div', {
        key: label,
        style: { display: 'flex', justifyContent: 'space-between', gap: '14px', fontSize: '12.5px', padding: '5px 0' },
      }, [
        h('span', { key: 'l', style: { color: '#64748b' } }, label),
        h('span', { key: 'v', style: { color: '#0f172a', fontWeight: 500 } }, String(value ?? '') || '—'),
      ]);

      return h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '2px',
          minWidth: '320px',
          maxWidth: '420px',
          padding: '14px 16px 12px',
          borderRadius: '12px',
          border: '1px solid rgba(148,163,184,.28)',
          background: 'rgba(148,163,184,.06)',
        },
      }, [
        h('div', {
          key: 'caption',
          style: { fontSize: '12px', fontWeight: 600, color: '#334155', letterSpacing: '.02em', marginBottom: '6px' },
        }, '第二大脑账号'),
        row('手机号', info?.phone || '未登录'),
        row('存储', mb(info?.storageUsed) + ' / ' + mb(info?.storageLimit)),
        row('服务器', '腾讯云（上海）'),
        row('状态', info?.disabled ? '已停用' : '运行中'),
        h('div', { key: 'act', style: { display: 'flex', gap: '8px', marginTop: '10px' } }, [
          confirming
            ? h('button', {
              key: 'yes',
              disabled: busy,
              onClick: logout,
              style: {
                padding: '6px 12px', borderRadius: '7px', cursor: busy ? 'default' : 'pointer',
                border: '1px solid rgba(220,38,38,.45)', background: 'rgba(220,38,38,.08)',
                color: '#b91c1c', fontSize: '12px',
              },
            }, busy ? '退出中…' : '确认退出')
            : h('button', {
              key: 'out',
              disabled: !info?.loggedIn,
              onClick: () => setConfirming(true),
              style: {
                padding: '6px 12px', borderRadius: '7px', cursor: info?.loggedIn ? 'pointer' : 'default',
                border: '1px solid rgba(148,163,184,.4)', background: 'transparent',
                color: '#475569', fontSize: '12px', opacity: info?.loggedIn ? 1 : 0.5,
              },
            }, '退出登录'),
          confirming
            ? h('button', {
              key: 'no',
              onClick: () => setConfirming(false),
              style: {
                padding: '6px 12px', borderRadius: '7px', cursor: 'pointer',
                border: '1px solid rgba(148,163,184,.35)', background: 'transparent',
                color: '#64748b', fontSize: '12px',
              },
            }, '取消')
            : h('button', {
              key: 'toggle',
              onClick: toggle,
              style: {
                padding: '6px 12px', borderRadius: '7px', cursor: 'pointer',
                border: '1px solid rgba(56,189,248,.4)', background: 'transparent',
                color: '#0369a1', fontSize: '12px',
              },
            }, info?.disabled ? '启用第二大脑' : '停用第二大脑'),
        ]),
        confirming
          ? h('div', { key: 'hint', style: { fontSize: '11px', color: '#b91c1c', marginTop: '6px' } },
            '退出后需要重新登录才能使用第二大脑。')
          : null,
      ]);
    }

    function AccountGate() {
      const [info, setInfo] = useState(null);
      const [phone, setPhone] = useState('');
      const [password, setPassword] = useState('');
      const [confirm, setConfirm] = useState('');
      const [mode, setMode] = useState('login');
      const [show, setShow] = useState(false);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');

      const pull = useCallback(async () => {
        try {
          const response = await fetch('/dsh-brain/account', { cache: 'no-store' });
          const payload = await response.json();
          setInfo(payload ?? null);
        } catch {
          setInfo({ ok: false, loggedIn: true, note: '无法读取账号状态' });
        }
      }, []);

      useEffect(() => {
        pull();
        const timer = setInterval(pull, 30000);
        const onFocus = () => pull();
        window.addEventListener('focus', onFocus);
        return () => {
          clearInterval(timer);
          window.removeEventListener('focus', onFocus);
        };
      }, [pull]);

      if (!info || info.loggedIn || info.disabled) return null;

      const skip = async () => {
        try {
          await fetch('/dsh-brain/account/enable', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ disabled: true }),
          });
        } catch {
          /* 忽略 */
        }
        setInfo({ ...(info ?? {}), loggedIn: false, disabled: true });
      };

      const submit = async (mode) => {
        setError('');
        setNotice('');
        const digits = phone.replace(/\D/g, '');
        if (!/^1[3-9]\d{9}$/.test(digits)) {
          setError('请输入 11 位手机号');
          return;
        }
        const issue = passwordIssue(password);
        if (issue) {
          setError(issue);
          return;
        }
        if (mode === 'register' && password !== confirm) {
          setError('两次输入的密码不一致');
          return;
        }
        setBusy(true);
        try {
          const response = await fetch('/dsh-brain/account/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ phone: digits, password, mode }),
          });
          const payload = await response.json();
          if (!payload?.ok) {
            setError(String(payload?.error ?? '登录失败'));
            return;
          }
          setNotice('已登录');
          setMode('login');
          setConfirm('');
          setPassword('');
          await pull();
        } catch {
          setError('连不上服务器，请检查网络或地址');
        } finally {
          setBusy(false);
        }
      };

      const field = {
        width: '100%',
        boxSizing: 'border-box',
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid rgba(148,163,184,.35)',
        background: 'rgba(15,23,42,.6)',
        color: '#e2e8f0',
        fontSize: '13px',
        outline: 'none',
      };

      return h('div', {
        'data-brain-gate': '1',
        style: {
          position: 'fixed',
          inset: '0',
          zIndex: 2147483000,
          background: 'rgba(2,6,23,.86)',
          backdropFilter: 'blur(3px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: 'inherit',
        },
      }, h('div', {
        style: {
          width: '360px',
          padding: '20px 20px 16px',
          borderRadius: '14px',
          background: '#0b1220',
          border: '1px solid rgba(56,189,248,.28)',
          boxShadow: '0 24px 60px rgba(2,6,23,.7)',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
        },
      }, [
        h('div', { key: 'head', style: { display: 'flex', alignItems: 'baseline', gap: '10px' } }, [
          h('div', { key: 'title', style: { flex: '1 1 auto', fontSize: '14px', fontWeight: 600, color: '#e2e8f0' } }, mode === 'register' ? '第二大脑 · 注册' : '第二大脑 · 登录'),
          h('span', {
            key: 'skip',
            onClick: skip,
            style: { fontSize: '11px', color: '#64748b', cursor: 'pointer', textDecoration: 'underline' },
          }, '不启动第二大脑'),
        ]),
        h('div', { key: 'hint', style: { fontSize: '11.5px', color: '#94a3b8', lineHeight: 1.6 } },
          '用手机号和密码登录；没有账号就直接注册，注册后立即可用。'),
        h('input', {
          key: 'phone',
          value: phone,
          inputMode: 'numeric',
          placeholder: '手机号',
          onChange: (event) => setPhone(event.target.value.replace(/\D/g, '').slice(0, 11)),
          style: field,
        }),
        h('div', { key: 'pwdwrap', style: { display: 'flex', gap: '6px' } }, [
          h('input', {
            key: 'password',
            value: password,
            type: show ? 'text' : 'password',
            placeholder: '密码',
            onChange: (event) => setPassword(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') submit('login'); },
            style: field,
          }),
          h('button', {
            key: 'eye',
            onClick: () => setShow((prev) => !prev),
            style: {
              flex: '0 0 auto', padding: '0 10px', borderRadius: '8px', cursor: 'pointer',
              border: '1px solid rgba(148,163,184,.35)', background: 'transparent',
              color: '#94a3b8', fontSize: '11.5px',
            },
          }, show ? '隐藏' : '显示'),
        ]),
        mode === 'register'
          ? h('input', {
            key: 'confirm',
            value: confirm,
            type: show ? 'text' : 'password',
            placeholder: '再输一次密码',
            onChange: (event) => setConfirm(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') submit('register'); },
            style: field,
          })
          : null,
        error
          ? h('div', { key: 'err', style: { fontSize: '11.5px', color: '#fca5a5' } }, error)
          : null,
        notice
          ? h('div', { key: 'ok', style: { fontSize: '11.5px', color: '#86efac' } }, notice)
          : null,
        h('div', { key: 'actions', style: { display: 'flex', gap: '8px', marginTop: '2px' } }, [
          h('button', {
            key: 'login',
            disabled: busy,
            onClick: () => { setMode('login'); setError(''); submit('login'); },
            style: {
              flex: '1 1 auto', padding: '9px 0', borderRadius: '9px', cursor: busy ? 'default' : 'pointer',
              border: '1px solid rgba(56,189,248,.45)', background: 'rgba(56,189,248,.16)',
              color: '#e0f2fe', fontSize: '13px', fontWeight: 600, opacity: busy ? 0.6 : 1,
            },
          }, '登录'),
          h('button', {
            key: 'register',
            disabled: busy,
            onClick: () => {
              setError('');
              if (mode !== 'register') {
                setMode('register');
                return;
              }
              submit('register');
            },
            style: {
              flex: '1 1 auto', padding: '9px 0', borderRadius: '9px', cursor: busy ? 'default' : 'pointer',
              border: '1px solid rgba(148,163,184,.35)', background: 'transparent',
              color: '#cbd5e1', fontSize: '13px', opacity: busy ? 0.6 : 1,
            },
          }, '注册新账号'),
        ]),
        info?.note
          ? h('div', { key: 'note', style: { fontSize: '10.5px', color: '#94a3b8' } }, String(info.note))
          : null,
      ]));
    }

    function AccountGateSafe() {
      return h(BrainErrorBoundary, null, h(AccountGate));
    }

    function StatusLamp() {
      const [state, setState] = useState('unknown');
      const chipRef = useRef(null);
      const [chipHeight, setChipHeight] = useState(null);
      const [port, setPort] = useState(null);
      const [lastHits, setLastHits] = useState([]);
      const [menu, setMenu] = useState(null);
      const menuRef = useRef(null);
      const [menuPos, setMenuPos] = useState(null);

      // 一进输入框/开始打字就预热，避免"发出去才冷启动、这轮召回落空"。
      useEffect(() => {
        let last = 0;
        const warm = () => {
          const now = Date.now();
          if (now - last < 60000) return;
          last = now;
          fetch('/dsh-brain/warm', { method: 'POST', cache: 'no-store' }).catch(() => {});
        };
        const isComposer = (node) => Boolean(node) && (
          node.tagName === 'TEXTAREA'
          || node.isContentEditable
          || (node.closest && node.closest('[contenteditable="true"]'))
        );
        const onInput = (event) => {
          if (isComposer(event.target)) warm();
        };
        const onFocus = (event) => {
          if (isComposer(event.target)) warm();
        };
        warm();
        window.addEventListener('input', onInput, true);
        window.addEventListener('focusin', onFocus, true);
        return () => {
          window.removeEventListener('input', onInput, true);
          window.removeEventListener('focusin', onFocus, true);
        };
      }, []);

      useEffect(() => {
        if (!menu) return undefined;
        const close = () => setMenu(null);
        document.addEventListener('mousedown', close);
        document.addEventListener('keydown', close);
        return () => {
          document.removeEventListener('mousedown', close);
          document.removeEventListener('keydown', close);
        };
      }, [menu]);

      useEffect(() => {
        let alive = true;
        let pollTimer = null;
        let hideTimer = null;
        const stateRef = { current: 'unknown' };

        const poll = async () => {
          try {
            const response = await fetch('/dsh-brain/status', { cache: 'no-store' });
            if (!response.ok) throw new Error(String(response.status));
            const data = await response.json();
            if (!alive) return;
            const nextState = data.state === 'remote' ? 'remote' : (data.state || 'unknown');
            stateRef.current = nextState;
            setState(nextState);
            setPort(data.port ?? null);
            setLastHits(Array.isArray(data.lastHits) ? data.lastHits : []);
          } catch {
            if (alive) {
              setState('offline');
              setPort(null);
            }
          }
        };

        const cancelSleep = () => {
          if (hideTimer) {
            clearTimeout(hideTimer);
            hideTimer = null;
          }
        };

        const onVisibility = () => {
          if (document.visibilityState === 'hidden') {
            cancelSleep();
            hideTimer = setTimeout(() => {
              hideTimer = null;
              if (stateRef.current !== 'remote') {
              fetch('/dsh-brain/sleep', { method: 'POST', cache: 'no-store' }).catch(() => {});
            }
            }, HIDE_BEFORE_SLEEP_MS);
          } else {
            cancelSleep();
            poll();
          }
        };

        // 旁边几颗状态 pill 多高，自己就多高（字号仍保持 10px）。
        const measure = () => {
          let node = chipRef.current;
          // 逐级向上找：真正和状态 pill 同级的祖先可能在上两层。
          for (let level = 0; level < 3 && node; level += 1) {
            const parent = node.parentElement;
            if (!parent) break;
            let tallest = 0;
            for (const child of parent.children) {
              if (child !== node && child.offsetHeight > 0) {
                tallest = Math.max(tallest, child.offsetHeight);
              }
            }
            if (tallest > 12 && tallest < 40) {
              setChipHeight(tallest);
              return;
            }
            node = parent;
          }
        };
        measure();
        // 新会话刚打开时，输入区还在重排；多跟几秒，收敛到真实高度
        let measureTicks = 0;
        const measureTimer = setInterval(() => {
          measure();
          measureTicks += 1;
          if (measureTicks > 24) clearInterval(measureTimer);
        }, 400);
        window.addEventListener('resize', measure);

        poll();
        pollTimer = setInterval(poll, 2000);
        document.addEventListener('visibilitychange', onVisibility);
        if (document.visibilityState === 'hidden') onVisibility();

        return () => {
          alive = false;
          if (pollTimer) clearInterval(pollTimer);
          clearInterval(measureTimer);
          window.removeEventListener('resize', measure);
          cancelSleep();
          document.removeEventListener('visibilitychange', onVisibility);
        };
      }, []);

      const anchor = (() => {
        const rect = chipRef.current?.getBoundingClientRect();
        if (rect) return { left: rect.left, top: rect.top, bottom: rect.bottom };
        return { left: menu?.x ?? 0, top: menu?.y ?? 0, bottom: menu?.y ?? 0 };
      })();

      useLayoutEffect(() => {
        if (!menu || !menuRef.current) return;
        const chip = chipRef.current?.getBoundingClientRect();
        const box = menuRef.current.getBoundingClientRect();
        const width = box.width || 190;
        const height = box.height || 210;
        const left = Math.max(8, Math.min((chip?.left ?? menu.x), window.innerWidth - width - 8));
        const below = (chip?.bottom ?? menu.y) + 6;
        const top = below + height <= window.innerHeight - 8
          ? below
          : Math.max(8, (chip?.top ?? menu.y) - height - 6);
        setMenuPos({ left, top });
      }, [menu]);

      const view = STATES[state] || STATES.unknown;
      const title = lastHits.length
        ? [view.text, '', '本次命中：', ...lastHits.map((hit, i) => `${i + 1}. ${hit.title}`)].join('\n')
        : view.text;

      return h('div', {
        ref: chipRef,
        title: menu ? undefined : title,
        role: 'button',
        className: 'dsh-brain-chip',
        tabIndex: 0,
        onClick: () => {
          // 菜单或写想法页面开着时，不触发联想场
          if (menu) return;
          window.dispatchEvent(new Event('dsh-brain-open'));
        },
        onContextMenu: (event) => {
          event.preventDefault();
          event.stopPropagation();
          setMenuPos(null);
          setMenu({ x: event.clientX, y: event.clientY });
        },
        'aria-live': 'polite',
        'aria-label': view.text,
        style: {
          height: chipHeight ?? undefined,
          display: 'inline-flex',
          alignItems: 'center',
          margin: '0',
          border: 'none',
          boxShadow: 'none',
          fontFamily: 'inherit',
          userSelect: 'none',
          whiteSpace: 'nowrap',
        },
      }, [
        h('style', { key: 'kf' }, KEYFRAMES + CHIP_CSS),
        h('svg', {
          key: 'dot',
          width: SIZE,
          height: SIZE,
          viewBox: `0 0 ${SIZE} ${SIZE}`,
          'aria-hidden': true,
          focusable: 'false',
          style: { display: 'block', flex: '0 0 auto', overflow: 'visible' },
        }, h('circle', {
          cx: SIZE / 2,
          cy: SIZE / 2,
          r: SIZE / 2,
          fill: view.color,
          style: { animation: view.animate ? 'dshBrainPulse 1.3s ease-in-out infinite' : 'none' },
        })),
        h('span', {
          key: 'text',
          style: {
            display: 'inline-block',
            border: 'none',
            background: 'transparent',
          },
        }, view.text),
        menu
          ? h('div', {
            key: 'menu',
            ref: menuRef,
            onMouseDown: (event) => event.stopPropagation(),
            onClick: (event) => event.stopPropagation(),
            style: {
              position: 'fixed',
              left: (menuPos?.left ?? 0) + 'px',
              top: (menuPos?.top ?? 0) + 'px',
              visibility: menuPos ? 'visible' : 'hidden',
              zIndex: 2147483000,
              minWidth: '168px',
              padding: '6px',
              borderRadius: '10px',
              background: 'rgba(14,20,32,.97)',
              border: '1px solid rgba(148,163,184,.22)',
              boxShadow: '0 16px 40px rgba(2,6,23,.42)',
              color: '#e2e8f0',
              fontSize: '12.5px',
              animation: 'dshBrainFade 140ms ease both',
            },
          }, [
            h('div', {
              key: 'idea',
              onClick: (event) => { event.stopPropagation(); setMenu(null); window.dispatchEvent(new Event('dsh-brain-idea-open')); },
              style: {
                padding: '8px 10px',
                borderRadius: '7px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              },
            }, ['✎', '写想法']),
            h('div', {
              key: 'mindread',
              onClick: (event) => { event.stopPropagation(); setMenu(null); window.dispatchEvent(new Event('dsh-brain-mindread')); },
              style: {
                padding: '8px 10px',
                borderRadius: '7px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              },
            }, ['◍', '读心师']),
            h('div', {
              key: 'concepts',
              onClick: (event) => { event.stopPropagation(); setMenu(null); window.dispatchEvent(new Event('dsh-brain-concepts')); },
              style: {
                padding: '8px 10px',
                borderRadius: '7px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              },
            }, ['✦', '概念场']),
            h('div', {
              key: 'all',
              onClick: (event) => {
                event.stopPropagation();
                setMenu(null);
                window.dispatchEvent(new Event('dsh-brain-open'));
                window.dispatchEvent(new Event('dsh-brain-open-all'));
              },
              style: {
                padding: '8px 10px',
                borderRadius: '7px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                opacity: .9,
              },
            }, ['▤', '全部记忆']),
            h('div', {
              key: 'memo',
              onClick: (event) => { event.stopPropagation(); setMenu(null); window.dispatchEvent(new Event('dsh-brain-memo')); },
              style: {
                padding: '8px 10px',
                borderRadius: '7px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              },
            }, ['◷', '计划']),
          ])
          : null,
      ]);
    }

    /* ------------------------------------------------- confirm modal */

    const BACKDROP = {
      position: 'fixed',
      inset: '0',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px',
      background: 'rgba(0, 0, 0, 0.45)',
      backdropFilter: 'blur(3px)',
      WebkitBackdropFilter: 'blur(3px)',
      zIndex: 2147483200,
    };

    const CARD = {
      width: 'min(560px, 100%)',
      maxHeight: '76vh',
      overflow: 'hidden',
      display: 'flex',
      flexDirection: 'column',
      borderRadius: '16px',
      border: '1px solid var(--dsw-alias-border-l)',
      background: 'var(--dsw-alias-bg-module-platform)',
      boxShadow: '0 24px 64px rgba(0, 0, 0, 0.38)',
      color: 'var(--dsw-alias-label-primary)',
      fontFamily: 'inherit',
    };

    const CARD_HEAD = {
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      padding: '16px 20px 6px',
      flex: '0 0 auto',
    };

    const HEAD_TEXT = {
      display: 'flex',
      flexDirection: 'column',
      gap: '3px',
      minWidth: '0',
      flex: '1 1 auto',
    };

    const CARD_BODY = {
      display: 'flex',
      flexDirection: 'column',
      gap: '10px',
      padding: '2px 20px 4px',
      overflowY: 'auto',
      flex: '1 1 auto',
      minHeight: '40px',
    };

    const CARD_FOOT = {
      display: 'flex',
      justifyContent: 'flex-end',
      gap: '10px',
      padding: '12px 20px 14px',
      borderTop: '1px solid var(--dsw-alias-border-l)',
      flex: '0 0 auto',
      background: 'var(--dsw-alias-bg-module-platform)',
    };

    const HEADER = {
      fontSize: '14px',
      fontWeight: '600',
      lineHeight: '1.35',
    };

    const QUESTION = {
      fontSize: '12px',
      lineHeight: '1.5',
      color: 'var(--dsw-alias-label-secondary)',
      wordBreak: 'break-word',
    };

    const DETAILS = {
      margin: '0',
      padding: '0',
      listStyle: 'none',
      display: 'flex',
      flexWrap: 'wrap',
      gap: '0 10px',
      fontSize: '11px',
      lineHeight: '1.5',
      color: 'var(--dsw-alias-label-tertiary)',
    };

    const FIELD_WRAP = {
      display: 'flex',
      flexDirection: 'column',
      gap: '4px',
    };

    const FIELD_LABEL = {
      fontSize: '11.5px',
      color: 'var(--dsw-alias-label-secondary)',
      display: 'flex',
      justifyContent: 'space-between',
      gap: '8px',
    };

    const INPUT = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '6px 9px',
      borderRadius: '8px',
      border: '1px solid var(--dsw-alias-border-l)',
      background: 'var(--dsw-alias-bg-overlay)',
      color: 'var(--dsw-alias-label-primary)',
      font: 'inherit',
      fontSize: '12.5px',
      lineHeight: '1.5',
      outline: 'none',
    };

    const TEXTAREA = {
      ...INPUT,
      minHeight: '104px',
      resize: 'vertical',
      lineHeight: '1.6',
    };

    const BTN = {
      appearance: 'none',
      cursor: 'pointer',
      padding: '9px 18px',
      borderRadius: '9px',
      font: 'inherit',
      fontSize: '13px',
      lineHeight: '1.2',
    };

    const BTN_CANCEL = {
      ...BTN,
      border: '1px solid var(--dsw-alias-border-l)',
      background: 'transparent',
      color: 'var(--dsw-alias-label-secondary)',
    };

    const BTN_APPROVE = {
      ...BTN,
      border: '1px solid transparent',
      background: 'var(--dsw-alias-button-info-fill)',
      color: 'var(--dsw-alias-label-primary-foreground)',
      fontWeight: '600',
    };

    function ConfirmModal() {
      const [item, setItem] = useState(null);
      const [values, setValues] = useState({});
      const [busy, setBusy] = useState(false);

      useEffect(() => {
        let alive = true;
        let timer = null;

        const tick = async () => {
          try {
            const response = await fetch('/dsh-brain/confirm/pending', { cache: 'no-store' });
            if (!response.ok) throw new Error(String(response.status));
            const data = await response.json();
            if (!alive) return;
            setItem(Array.isArray(data?.pending) && data.pending.length ? data.pending[0] : null);
          } catch {
            if (alive) setItem(null);
          }
        };

        tick();
        timer = setInterval(tick, POLL_MS);
        return () => {
          alive = false;
          if (timer) clearInterval(timer);
        };
      }, []);

      // 新的一张确认卡出现时：先播 1 秒「毛玻璃 + 大脑」入场，再用它的字段初值填进可编辑状态。
      const itemId = item?.id;
      const [revealed, setRevealed] = useState(false);
      const [brainGone, setBrainGone] = useState(false);

      useEffect(() => {
        if (!itemId) return undefined;
        const seed = {};
        for (const field of item.fields ?? []) seed[field.key] = field.value;
        setValues(seed);
        setRevealed(false);
        setBrainGone(false);
        const revealTimer = setTimeout(() => setRevealed(true), 1000);
        // 大脑淡出后从 DOM 摘掉，别让 300 个闪烁动画在弹窗背后一直跑。
        const dropTimer = setTimeout(() => setBrainGone(true), 1900);
        return () => {
          clearTimeout(revealTimer);
          clearTimeout(dropTimer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [itemId]);

      const answer = useCallback(async (approved) => {
        if (!item || busy) return;
        setBusy(true);
        try {
          await fetch('/dsh-brain/confirm/answer', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            cache: 'no-store',
            body: JSON.stringify({ id: item.id, approved, values: approved ? values : null }),
          });
        } catch {
          /* 网络失败就当没点，Host 会在 3 分钟后按取消收尾 */
        }
        setBusy(false);
        setItem(null);
      }, [item, busy, values]);

      useEffect(() => {
        if (!item) return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            answer(false);
          }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
      }, [item, answer]);

      if (!item) return null;

      const fields = item.fields ?? [];

      return h('div', {
        style: {
          ...BACKDROP,
          background: revealed ? 'rgba(0, 0, 0, 0.42)' : 'rgba(0, 0, 0, 0.28)',
          backdropFilter: `blur(${revealed ? 3 : 14}px)`,
          WebkitBackdropFilter: `blur(${revealed ? 3 : 14}px)`,
          transition: 'backdrop-filter 720ms ease, -webkit-backdrop-filter 720ms ease, background 720ms ease',
        },
        role: 'presentation',
      }, [
        // 入场：中央一颗大脑，随后淡出，淡出结束就从 DOM 移除。
        brainGone ? null : h('div', {
          key: 'intro-brain',
          style: {
            position: 'fixed',
            left: '50%',
            top: '50%',
            transform: revealed ? 'translate(-50%, -50%) scale(1.12)' : 'translate(-50%, -50%) scale(1)',
            opacity: revealed ? 0 : 1,
            transition: 'opacity 620ms ease 120ms, transform 900ms ease',
            pointerEvents: 'none',
            zIndex: 1,
          },
        }, h(BrainGlyph, { size: 220 })),
        h('div', {
          style: {
            ...CARD,
            opacity: revealed ? 1 : 0,
            transform: revealed ? 'translateY(0) scale(1)' : 'translateY(10px) scale(0.985)',
            transition: 'opacity 420ms ease 260ms, transform 420ms ease 260ms',
            pointerEvents: revealed ? 'auto' : 'none',
            position: 'relative',
            zIndex: 2,
          },
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': item.header,
        }, [
          h('div', { key: 'head', style: CARD_HEAD }, [
            h('div', { key: 'headText', style: HEAD_TEXT }, [
              h('div', { key: 'header', style: HEADER }, item.header),
              item.question ? h('div', { key: 'question', style: QUESTION }, item.question) : null,
              item.details && item.details.length
                ? h('ul', { key: 'details', style: DETAILS }, item.details.map((line, index) => (
                  h('li', { key: index }, line)
                )))
                : null,
            ]),
          ]),
        h('div', { key: 'body', style: CARD_BODY }, fields.length
          ? fields.map((field) => h('label', {
            key: field.key,
            style: FIELD_WRAP,
          }, [
            h('span', {
              key: 'label',
              style: FIELD_LABEL,
            }, [
              h('span', { key: 'text' }, field.label),
              field.multiline
                ? h('span', { key: 'count' }, `${(values[field.key] ?? '').length} 字`)
                : null,
            ]),
            field.multiline
              ? h('textarea', {
                key: 'input',
                style: TEXTAREA,
                value: values[field.key] ?? '',
                disabled: busy,
                onChange: (event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value })),
              })
              : h('input', {
                key: 'input',
                style: INPUT,
                value: values[field.key] ?? '',
                disabled: busy,
                onChange: (event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value })),
              }),
          ]))
          : h('div', { key: 'empty', style: QUESTION }, '这一步没有可修改的内容。')),
        h('div', { key: 'foot', style: CARD_FOOT }, [
          h('button', {
            key: 'cancel',
            type: 'button',
            style: busy ? { ...BTN_CANCEL, opacity: 0.6 } : BTN_CANCEL,
            disabled: busy,
            onClick: () => answer(false),
          }, item.cancel),
          h('button', {
            key: 'approve',
            type: 'button',
            style: busy ? { ...BTN_APPROVE, opacity: 0.6 } : BTN_APPROVE,
            disabled: busy,
            onClick: () => answer(true),
          }, item.approve),
        ]),
      ]),
      ]);
    }

    /* ------------------------------------------------- memory spinner */

    const ACTIVITY_POLL_MS = 700;
    const BRAIN_KEYFRAMES = '@keyframes dshBrainFlow{0%{stroke-dashoffset:120}100%{stroke-dashoffset:0}}'
      + '@keyframes dshBrainTwinkle{0%,100%{opacity:.45}50%{opacity:1}}'
      + '@keyframes dshBrainBreath{0%,100%{transform:scale(1)}50%{transform:scale(1.035)}}'
      + '@keyframes dshBrainHalo{0%,100%{opacity:.45}50%{opacity:.95}}'
      + '@keyframes dshBrainFade{0%{opacity:0;transform:translate(-50%,-46%)}100%{opacity:1;transform:translate(-50%,-50%)}}';

    const ACTIVITY_WRAP = {
      position: 'fixed',
      left: '50%',
      top: '50%',
      transform: 'translate(-50%, -50%)',
      zIndex: 2147483100,
      pointerEvents: 'none',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      animation: 'dshBrainFade 180ms ease-out',
    };

    const ACTIVITY_CARD = {
      display: 'flex',
      alignItems: 'center',
      gap: '16px',
      padding: '16px 22px',
      borderRadius: '16px',
      border: '1px solid rgba(56, 189, 248, 0.28)',
      background: 'var(--dsw-alias-bg-module-platform)',
      boxShadow: '0 18px 50px rgba(0, 0, 0, 0.38), 0 0 24px rgba(56, 189, 248, 0.12)',
      color: 'var(--dsw-alias-label-primary)',
      fontFamily: 'inherit',
    };

    /* 点线搭出来的“数字大脑”：先有一个左右半球的轮廓，纤维按同心脑回铺在里面，
     * 几条纤维上有光带反复穿行；轮廓点本身就构成大脑的边。 */
    // 轮廓与沟回取自 Openclipart「brain-jon-phillips-03」（公有领域），
    // 归一化到 0–100 的 viewBox。
    const BRAIN_OUTLINE_PTS = [[46.5,78.6],[46.0,78.7],[45.4,79.0],[45.0,79.2],[44.6,79.4],[44.1,79.7],[43.7,80.0],[43.3,80.2],[42.8,80.5],[42.4,80.8],[41.7,81.2],[40.9,81.5],[40.1,81.7],[39.3,81.9],[38.4,82.0],[37.6,82.0],[36.7,82.0],[36.0,81.8],[35.2,81.6],[34.6,81.3],[34.0,81.0],[33.6,80.5],[33.4,80.3],[33.0,80.0],[32.6,79.8],[32.1,79.6],[31.6,79.4],[31.0,79.2],[30.6,79.1],[30.2,79.0],[29.9,78.9],[29.3,78.6],[29.0,78.4],[28.7,78.2],[28.4,78.0],[28.0,77.7],[27.7,77.4],[27.3,77.1],[26.9,76.7],[26.5,76.3],[26.1,75.9],[25.8,75.6],[25.6,75.3],[25.3,75.0],[25.0,74.5],[24.8,73.9],[24.6,73.4],[24.3,71.5],[22.3,71.7],[21.6,71.7],[21.3,71.8],[20.9,71.8],[20.5,71.8],[20.1,71.9],[19.7,71.9],[19.3,72.0],[18.9,72.0],[18.5,72.0],[18.1,72.1],[17.4,72.1],[17.1,72.2],[16.7,72.2],[16.3,72.2],[15.7,72.2],[15.1,72.1],[14.6,72.1],[14.1,71.9],[13.8,71.8],[13.4,71.6],[13.0,71.4],[12.7,71.2],[12.3,71.0],[12.0,70.7],[11.7,70.5],[11.4,70.2],[11.1,69.8],[10.9,69.4],[11.2,69.2],[11.6,69.1],[12.1,69.0],[12.7,68.9],[13.3,68.8],[13.9,68.7],[14.5,68.6],[15.0,68.5],[15.3,68.4],[15.7,68.3],[15.3,68.2],[14.8,68.1],[14.3,68.0],[13.6,67.9],[13.3,67.8],[12.9,67.8],[11.5,67.6],[10.2,67.3],[9.0,66.8],[8.0,66.2],[7.1,65.5],[6.3,64.6],[5.6,63.6],[5.0,62.5],[4.6,61.2],[4.2,59.8],[4.1,58.3],[4.0,56.6],[4.0,55.7],[4.1,54.7],[4.2,53.8],[4.3,52.9],[4.5,51.9],[4.7,51.0],[5.0,50.0],[5.3,49.1],[5.7,48.1],[6.2,47.0],[6.7,45.9],[7.2,44.8],[7.5,44.2],[7.8,43.5],[8.1,42.9],[8.4,42.3],[8.6,41.8],[8.9,41.2],[9.2,40.7],[9.4,40.2],[9.6,39.8],[9.7,39.4],[10.0,38.9],[10.2,38.4],[10.5,38.0],[10.8,37.5],[11.1,37.1],[11.5,36.6],[12.0,36.1],[12.5,35.6],[13.1,35.1],[13.7,34.6],[14.3,34.0],[15.1,33.5],[15.8,32.9],[16.1,32.7],[16.4,32.5],[16.8,32.2],[17.1,32.0],[17.3,31.7],[17.6,31.5],[17.9,31.3],[18.4,30.8],[18.7,30.5],[19.2,30.0],[19.6,29.6],[20.1,29.2],[20.6,28.7],[21.2,28.3],[21.9,27.8],[22.6,27.4],[23.2,26.9],[23.9,26.5],[24.6,26.2],[25.3,25.8],[25.9,25.5],[26.4,25.3],[26.8,25.1],[27.3,24.9],[27.7,24.7],[28.2,24.5],[28.8,24.3],[29.4,24.1],[29.9,23.8],[30.5,23.6],[31.1,23.3],[31.7,23.1],[32.3,22.8],[32.9,22.6],[33.5,22.3],[34.0,22.1],[34.6,21.8],[35.2,21.5],[35.7,21.3],[36.2,21.0],[36.6,20.8],[37.1,20.6],[37.4,20.4],[37.9,20.1],[38.4,19.8],[38.9,19.5],[39.4,19.3],[39.8,19.2],[40.2,19.1],[40.6,19.0],[41.0,18.9],[41.4,18.7],[41.7,18.5],[42.4,18.2],[42.8,18.1],[43.4,18.1],[44.0,18.0],[44.6,18.0],[45.2,18.0],[45.9,18.0],[46.5,18.1],[47.0,18.1],[47.5,18.3],[47.9,18.4],[48.3,18.6],[48.6,18.9],[48.8,19.2],[49.0,19.6],[49.4,19.8],[49.7,20.0],[50.3,20.1],[50.6,20.2],[51.0,20.2],[51.5,20.3],[52.0,20.3],[52.4,20.4],[52.8,20.4],[53.3,20.4],[53.7,20.4],[54.2,20.5],[54.6,20.5],[55.1,20.5],[55.5,20.5],[55.9,20.5],[56.3,20.5],[56.7,20.5],[57.4,20.5],[57.7,20.5],[58.1,20.6],[58.4,20.6],[58.8,20.6],[59.2,20.7],[59.6,20.8],[59.9,20.8],[60.3,20.9],[60.6,21.0],[61.0,21.1],[61.3,21.2],[61.7,21.4],[62.0,21.5],[62.6,21.6],[63.2,21.7],[63.6,21.7],[64.0,21.7],[64.3,21.6],[64.8,21.4],[65.3,21.3],[65.7,21.3],[66.1,21.2],[66.5,21.2],[66.9,21.3],[67.3,21.4],[67.7,21.6],[68.1,21.8],[68.6,22.1],[69.0,22.4],[69.4,22.7],[69.9,23.2],[70.5,23.6],[71.0,23.9],[71.5,24.3],[72.0,24.6],[72.5,24.9],[72.9,25.1],[73.4,25.3],[73.8,25.4],[74.2,25.5],[74.6,25.6],[75.0,25.6],[75.4,25.7],[75.8,25.7],[76.2,25.9],[76.6,26.0],[77.0,26.3],[77.3,26.5],[77.7,26.8],[78.0,27.1],[78.3,27.4],[78.5,27.8],[78.7,28.1],[78.9,28.5],[79.0,28.9],[79.2,29.3],[79.4,29.6],[79.8,29.7],[80.5,29.9],[80.8,30.1],[81.2,30.3],[81.6,30.5],[81.9,30.8],[82.3,31.1],[82.6,31.5],[82.9,31.8],[83.2,32.2],[83.5,32.5],[83.8,33.0],[84.2,33.6],[84.6,34.1],[85.1,34.6],[85.5,35.0],[86.0,35.4],[86.3,35.7],[86.7,36.1],[87.0,36.5],[87.4,36.9],[87.7,37.3],[88.0,37.7],[88.2,38.2],[88.5,38.6],[88.6,39.0],[88.8,39.4],[88.9,39.7],[88.9,40.1],[89.1,40.4],[89.4,40.6],[90.0,40.7],[90.3,40.9],[90.6,41.2],[91.0,41.6],[91.3,42.0],[91.7,42.6],[92.1,43.2],[92.5,44.0],[92.9,44.8],[93.4,45.7],[93.8,46.8],[94.2,47.6],[94.6,48.4],[94.9,49.1],[95.1,49.7],[95.3,50.2],[95.4,50.7],[95.6,51.1],[95.7,51.5],[95.7,52.1],[95.7,52.7],[95.7,53.1],[95.7,53.5],[95.7,54.0],[95.7,54.5],[95.8,54.9],[95.9,55.3],[96.0,55.8],[96.0,56.4],[96.0,57.2],[95.8,58.1],[95.7,59.0],[95.5,60.0],[95.3,61.0],[95.0,62.0],[94.7,62.9],[94.4,63.8],[94.1,64.5],[93.8,65.1],[93.5,65.5],[93.2,65.9],[92.9,66.2],[92.5,66.5],[92.2,66.7],[91.8,67.0],[91.4,67.1],[91.1,67.3],[90.7,67.4],[90.3,67.4],[89.9,67.4],[89.5,67.3],[88.9,67.2],[88.6,67.1],[88.2,67.1],[87.7,67.1],[87.1,67.0],[86.4,67.0],[85.7,67.1],[84.8,67.2],[83.9,67.4],[83.0,67.6],[82.0,67.8],[81.2,68.0],[80.4,68.1],[79.7,68.2],[79.1,68.2],[78.5,68.2],[78.0,68.1],[77.4,68.0],[76.8,67.9],[76.1,67.8],[75.4,67.6],[74.6,67.5],[73.3,67.3],[72.3,67.2],[71.4,67.2],[70.7,67.3],[70.0,67.4],[69.4,67.6],[68.8,67.9],[68.3,68.2],[67.7,68.6],[67.0,68.9],[66.1,69.3],[65.2,69.7],[64.6,69.9],[64.3,70.0],[63.9,70.2],[63.6,70.3],[63.1,70.5],[62.7,70.6],[62.2,70.7],[61.8,70.9],[61.3,71.0],[60.8,71.1],[60.2,71.2],[59.7,71.2],[59.1,71.3],[58.7,71.2],[58.2,71.2],[57.8,71.1],[57.4,71.0],[57.0,71.0],[56.6,70.9],[56.2,70.9],[55.7,71.0],[55.3,71.1],[54.8,71.3],[54.3,71.6],[53.9,71.8],[53.5,72.0],[53.2,72.2],[52.9,72.4],[52.4,72.8],[52.1,73.0],[51.8,73.3],[51.5,73.6],[51.1,73.9],[50.7,74.3],[50.3,74.6],[49.9,75.0],[49.5,75.4],[49.0,75.9],[48.6,76.4],[48.1,76.8],[47.7,77.3],[47.3,77.7],[47.0,78.0],[46.7,78.3],[46.5,78.6]];

    const BRAIN_SULCI = [
      [[34.2,78.8],[35.3,78.2],[35.9,77.1],[36.1,76.0],[36.1,74.8],[36.4,74.8],[36.9,76.3],[37.6,77.2],[38.5,78.1],[39.7,78.7],[41.0,79.1],[42.5,79.2],[44.1,79.0],[45.2,78.6],[46.2,77.9],[47.4,76.9],[48.6,75.6],[49.6,74.5],[50.6,73.4],[51.6,72.5],[52.6,71.8],[54.6,70.7],[53.1,69.6],[51.7,68.5],[48.9,70.4],[47.7,71.2],[46.4,71.9],[45.2,72.6],[43.9,73.3],[43.0,73.9],[43.0,74.8],[44.1,75.2],[43.7,75.6],[42.7,75.1],[42.1,74.2],[43.0,73.3],[44.1,72.6],[45.3,72.0],[46.9,71.1],[48.3,70.2],[49.6,69.2],[50.6,68.5],[51.0,67.6],[49.9,67.0],[48.8,66.6],[47.6,66.2],[46.3,65.9],[45.0,65.7],[42.4,65.5],[44.7,65.4],[46.2,65.5],[47.6,65.7],[48.8,66.0],[49.9,66.4],[50.7,65.9],[51.8,64.9],[53.0,64.4],[54.2,64.1],[55.4,64.0],[56.5,64.3],[55.4,64.6],[54.0,64.7],[52.7,65.0],[51.7,65.7],[51.1,66.6],[51.6,67.7],[52.6,68.6],[53.6,69.3],[54.7,70.0],[56.0,70.5],[57.3,70.6],[58.6,70.6],[59.9,70.6],[61.4,70.5],[62.9,70.0],[64.2,69.5],[65.9,68.7],[67.1,68.1],[68.2,67.7],[70.1,67.0],[71.8,66.6],[73.3,66.5],[74.7,66.6],[76.1,67.0],[77.2,67.3],[78.5,67.5],[79.8,67.4],[81.0,67.2],[82.5,67.0],[83.6,66.9],[84.8,66.9],[85.9,66.8],[87.0,66.9],[88.8,66.9],[90.8,66.8],[92.2,66.4],[93.2,65.4],[94.0,63.9],[94.4,62.8],[94.7,61.5],[95.1,60.0],[95.4,58.4],[95.6,57.1],[95.5,55.6],[95.0,54.0],[94.3,52.8],[93.8,51.7],[93.3,50.5],[93.0,49.4],[92.6,48.2],[92.0,47.2],[91.5,47.5],[91.6,48.8],[91.7,49.9],[91.5,49.8],[91.2,48.6],[90.9,47.5],[90.5,46.2],[89.4,45.1],[88.2,44.6],[87.4,45.3],[86.9,46.3],[86.2,47.3],[85.3,48.3],[84.3,49.4],[83.4,50.5],[82.6,51.4],[81.9,52.3],[81.2,52.8],[81.8,51.8],[82.7,50.8],[83.4,49.9],[84.3,48.9],[85.3,47.6],[86.1,46.7],[86.9,45.6],[87.0,44.1],[86.4,42.8],[85.7,41.8],[84.6,40.8],[83.2,39.8],[81.9,38.8],[80.9,38.2],[79.7,37.7],[79.1,38.4],[79.0,37.3],[78.1,36.5],[77.0,35.9],[75.8,35.5],[74.9,35.8],[75.2,36.9],[74.7,36.7],[74.1,35.4],[73.3,34.3],[72.2,33.5],[70.8,32.9],[68.9,32.4],[66.6,32.2],[65.3,32.1],[64.2,32.1],[62.9,32.1],[62.9,33.0],[62.8,33.6],[62.2,32.5],[61.3,31.3],[60.0,30.3],[58.5,29.6],[57.4,29.5],[56.2,29.8],[55.5,30.7],[54.7,31.7],[53.9,32.8],[53.3,34.0],[52.6,35.1],[52.0,36.1],[51.4,37.2],[50.8,38.1],[50.0,39.3],[49.6,40.5],[50.0,41.6],[50.3,42.7],[50.5,43.8],[50.6,45.5],[50.3,44.0],[50.0,42.9],[49.5,41.8],[49.0,40.8],[49.4,39.6],[50.0,38.4],[50.6,37.4],[51.2,36.4],[50.7,35.5],[50.0,36.2],[50.3,35.1],[51.3,35.3],[52.2,35.0],[53.0,33.7],[53.5,32.5],[53.4,31.3],[52.3,30.4],[51.3,29.8],[52.2,29.9],[53.1,30.5],[54.2,31.4],[54.9,30.4],[55.9,29.5],[56.9,28.8],[58.0,28.2],[59.1,27.3],[59.7,26.3],[58.7,26.2],[57.5,26.1],[56.5,25.6],[57.5,25.5],[58.8,25.6],[60.0,25.5],[60.9,24.7],[61.7,23.7],[62.4,22.7],[61.8,21.8],[60.3,21.4],[59.1,21.2],[57.8,20.9],[56.6,21.1],[57.3,21.9],[58.4,22.2],[59.4,22.8],[58.4,22.8],[57.0,22.2],[55.9,21.7],[54.7,21.3],[53.4,20.9],[52.3,20.7],[49.4,20.5],[48.8,22.0],[48.3,23.3],[47.7,24.6],[47.2,26.0],[46.5,27.6],[46.0,28.8],[45.6,30.3],[45.4,32.0],[45.3,33.5],[45.3,35.3],[45.2,36.8],[45.1,38.1],[44.9,39.2],[44.6,40.4],[44.2,41.9],[43.7,43.2],[43.4,44.3],[43.1,45.4],[42.8,46.9],[42.6,48.2],[42.6,49.7],[43.7,48.8],[44.8,48.2],[46.0,47.7],[47.2,47.4],[48.6,47.1],[49.8,46.8],[51.2,46.5],[52.6,46.2],[53.8,46.0],[55.0,45.8],[56.5,45.5],[57.7,45.2],[58.7,44.5],[58.8,43.4],[58.2,41.8],[57.4,40.9],[56.3,40.2],[55.6,39.5],[56.6,39.9],[57.6,40.6],[58.7,41.0],[59.0,39.9],[58.9,38.7],[58.8,37.4],[58.4,36.2],[58.8,36.4],[59.2,37.4],[59.3,38.6],[59.3,39.7],[59.3,41.2],[59.2,42.9],[59.2,44.0],[59.4,45.1],[60.4,45.4],[61.4,46.0],[62.7,46.1],[63.7,45.8],[63.4,46.3],[62.3,46.8],[61.3,47.5],[60.3,48.2],[59.8,49.3],[59.8,50.6],[60.0,51.8],[60.6,53.0],[61.4,53.8],[62.5,53.7],[63.7,53.4],[64.7,53.0],[66.1,52.3],[67.4,51.2],[68.8,49.8],[70.1,48.2],[71.1,46.5],[71.9,44.9],[72.3,43.7],[72.8,42.6],[73.7,41.7],[74.8,41.3],[74.7,41.7],[73.7,42.3],[73.0,43.4],[72.6,44.5],[71.9,46.0],[71.0,47.6],[69.9,49.1],[68.7,50.6],[67.4,51.8],[66.3,52.7],[65.3,53.4],[64.5,54.3],[64.2,54.8],[63.3,54.1],[62.1,54.4],[60.6,55.3],[59.6,55.9],[58.5,56.6],[57.4,57.2],[56.1,57.7],[54.9,58.1],[54.4,59.1],[55.2,60.0],[56.6,61.0],[57.8,61.6],[58.8,62.1],[59.8,62.1],[60.2,61.0],[60.5,59.9],[60.8,58.5],[61.1,58.2],[61.0,59.4],[60.4,62.5],[61.5,63.6],[62.4,64.4],[63.8,64.8],[65.3,64.8],[66.7,64.7],[68.0,64.5],[69.1,64.2],[70.4,63.4],[71.2,62.5],[71.9,61.7],[71.3,63.2],[70.3,64.0],[68.9,64.7],[67.3,65.3],[65.7,65.6],[64.3,65.5],[63.1,65.2],[62.0,65.8],[60.9,66.4],[59.5,66.9],[58.0,67.1],[55.6,67.1],[57.7,66.8],[58.9,66.6],[60.2,66.3],[61.4,65.7],[62.0,64.8],[61.2,63.9],[60.2,63.1],[59.0,62.7],[57.6,62.1],[56.6,61.5],[55.6,61.0],[54.7,60.3],[54.1,59.3],[53.9,58.1],[53.2,58.2],[52.6,59.8],[51.9,61.0],[50.9,62.3],[49.9,63.4],[49.0,64.3],[48.5,64.3],[49.5,63.3],[50.5,62.2],[51.2,61.1],[51.9,60.1],[52.4,59.1],[52.8,57.7],[52.7,56.4],[52.2,55.2],[51.6,54.0],[50.9,53.1],[50.7,52.3],[51.6,53.1],[52.2,54.1],[52.8,55.4],[53.3,56.6],[54.3,57.2],[55.5,57.2],[56.6,57.0],[57.9,56.4],[58.9,55.9],[59.9,55.2],[60.7,54.4],[60.3,53.4],[59.8,52.4],[59.3,51.3],[59.1,50.2],[59.4,49.0],[60.3,47.9],[61.0,47.0],[60.6,45.9],[58.3,45.9],[56.8,46.1],[55.0,46.3],[53.2,46.6],[51.3,46.9],[49.5,47.3],[47.8,47.7],[46.3,48.2],[45.1,48.6],[43.9,49.2],[43.1,50.0],[42.4,51.1],[42.0,52.1],[41.9,53.3],[42.4,54.4],[43.1,55.4],[44.1,56.3],[45.3,56.9],[46.5,57.3],[47.7,57.4],[48.4,57.9],[47.2,57.9],[46.0,57.7],[44.8,57.6],[43.7,57.6],[43.2,58.5],[43.0,59.7],[42.2,60.6],[41.0,61.0],[39.7,61.2],[38.4,61.6],[37.5,62.3],[36.7,63.3],[36.5,64.4],[37.2,65.4],[37.9,66.5],[38.4,67.7],[39.1,68.7],[40.2,69.3],[41.3,69.6],[40.3,69.7],[39.7,70.5],[39.2,71.6],[39.2,70.8],[39.1,69.6],[38.4,68.8],[37.8,67.5],[37.0,65.9],[36.1,64.8],[35.0,64.7],[33.6,65.4],[32.4,66.2],[31.6,67.0],[30.7,68.4],[30.3,70.0],[30.3,71.3],[30.4,72.4],[30.4,73.5],[30.0,73.1],[29.9,71.5],[29.9,70.3],[30.1,69.2],[30.4,67.9],[31.3,66.8],[32.1,66.0],[33.0,65.2],[34.3,64.4],[35.6,63.9],[36.4,63.0],[37.0,62.0],[37.7,61.1],[38.8,60.9],[40.0,60.8],[41.4,60.5],[42.4,59.8],[42.6,58.7],[42.8,57.6],[43.0,56.5],[42.5,55.4],[42.0,54.4],[41.6,53.2],[41.3,52.0],[40.2,52.0],[39.0,52.9],[38.0,54.0],[37.1,55.0],[36.4,55.9],[35.7,57.0],[35.3,58.1],[35.1,59.2],[34.7,58.7],[35.1,57.5],[34.3,57.6],[32.8,58.7],[31.1,60.1],[30.2,60.8],[28.6,62.1],[27.6,63.0],[26.9,64.2],[26.3,65.4],[25.8,66.7],[25.4,67.9],[25.5,69.0],[26.3,69.9],[26.7,70.7],[25.9,69.9],[24.9,69.6],[24.8,71.0],[24.9,72.4],[25.1,73.8],[25.8,75.1],[26.6,76.1],[27.6,77.0],[28.7,77.8],[29.8,78.4],[31.2,78.9],[32.4,79.1],[33.5,79.0],[34.2,78.8]],
      [[14.0,66.3],[13.4,65.4],[12.0,65.0],[10.3,64.7],[8.8,64.3],[7.6,63.5],[7.3,62.4],[6.8,61.2],[6.2,60.0],[5.6,58.9],[5.2,57.9],[5.5,57.8],[5.9,58.9],[6.4,59.9],[7.1,60.8],[8.1,60.5],[9.1,59.7],[9.5,58.3],[9.6,57.1],[9.7,55.9],[9.6,54.7],[8.5,54.4],[7.6,54.9],[7.2,54.7],[8.2,54.1],[9.3,53.8],[9.6,52.5],[10.0,50.9],[10.5,49.5],[11.2,48.5],[12.1,47.7],[13.6,47.2],[14.8,47.1],[15.3,46.1],[15.4,44.9],[15.9,43.9],[15.9,44.9],[15.6,46.3],[15.8,47.9],[16.2,49.2],[16.8,50.6],[17.3,51.8],[17.9,53.0],[18.4,54.1],[17.9,53.8],[17.2,52.5],[16.4,50.9],[15.8,49.4],[15.3,48.4],[14.6,47.5],[13.5,47.6],[12.4,48.0],[11.5,48.8],[10.8,50.1],[10.4,51.7],[10.2,53.3],[10.3,54.9],[10.7,56.2],[11.2,57.4],[10.5,56.9],[9.9,57.4],[9.8,58.6],[10.1,59.9],[10.6,61.1],[12.0,62.6],[19.9,62.5],[27.9,62.4],[29.3,61.0],[30.1,60.2],[30.4,59.2],[29.8,58.1],[28.9,57.1],[27.7,56.5],[26.0,56.2],[24.7,56.1],[23.3,56.1],[23.1,55.6],[24.5,55.5],[25.6,55.6],[26.8,55.8],[28.3,56.2],[29.3,56.8],[30.3,56.4],[30.7,55.2],[30.5,53.7],[30.3,52.5],[30.0,51.4],[29.8,50.0],[29.7,48.8],[29.5,47.5],[29.2,46.4],[30.2,46.3],[30.4,47.6],[30.3,49.1],[30.5,50.7],[30.7,52.5],[31.0,54.2],[31.4,55.7],[31.8,56.8],[32.8,57.3],[33.9,57.1],[35.1,56.2],[35.9,55.4],[36.9,54.4],[38.2,52.9],[39.1,51.8],[39.7,50.3],[39.4,48.8],[38.8,47.5],[38.3,46.3],[38.1,45.2],[38.5,43.8],[39.2,42.7],[40.2,42.1],[39.9,42.6],[39.0,43.7],[38.8,44.8],[39.0,46.2],[39.4,47.4],[39.7,48.6],[40.0,49.7],[40.3,50.8],[41.4,51.3],[42.1,50.4],[42.2,49.1],[42.2,47.8],[42.4,46.5],[42.8,44.9],[43.1,43.7],[43.5,42.4],[44.0,40.9],[44.3,39.6],[44.6,38.5],[44.8,36.8],[44.8,35.5],[44.8,33.8],[44.9,32.1],[45.1,30.5],[45.5,29.0],[46.1,27.2],[47.0,25.2],[47.5,24.0],[48.0,22.8],[48.4,21.7],[48.8,20.6],[48.6,19.4],[47.5,18.7],[46.1,18.4],[45.0,18.3],[43.7,18.4],[42.5,18.6],[42.3,19.5],[43.0,20.5],[43.6,21.4],[43.3,22.5],[42.7,23.7],[42.1,24.7],[41.5,25.7],[41.2,26.9],[41.1,28.0],[41.0,29.3],[40.6,31.0],[40.1,32.7],[39.2,34.3],[38.0,36.1],[37.3,37.0],[36.5,37.9],[35.6,39.0],[34.6,40.1],[33.7,41.1],[32.5,42.4],[31.7,43.6],[32.2,44.5],[32.9,45.6],[33.3,46.7],[33.8,47.9],[34.3,48.9],[35.0,50.2],[34.2,49.3],[33.6,48.3],[33.0,47.2],[32.5,45.9],[31.9,44.8],[30.9,44.1],[29.8,43.7],[28.6,43.5],[27.7,44.3],[27.2,45.8],[26.9,47.4],[26.5,49.0],[26.0,50.2],[25.3,51.1],[24.4,51.9],[23.2,52.6],[21.9,53.2],[20.8,54.0],[20.0,54.9],[19.5,55.9],[19.3,57.5],[19.8,58.5],[20.9,58.9],[22.2,59.1],[25.3,59.5],[22.6,59.4],[21.0,59.2],[19.4,58.9],[17.9,58.5],[16.5,58.0],[15.4,57.4],[14.5,56.7],[13.8,55.9],[14.4,56.0],[15.4,56.8],[16.5,57.4],[18.9,58.4],[18.9,57.0],[19.1,55.7],[19.7,54.5],[20.6,53.4],[21.7,52.7],[23.0,52.2],[21.3,50.4],[20.6,49.5],[20.0,48.5],[19.3,47.2],[19.0,45.9],[19.6,46.7],[20.1,47.9],[20.9,48.6],[22.0,48.2],[23.1,47.3],[23.9,46.3],[24.6,45.2],[25.3,44.4],[26.1,43.5],[27.1,42.6],[26.0,44.0],[25.3,44.9],[24.6,46.0],[24.0,47.0],[23.2,47.9],[22.2,48.6],[21.2,49.3],[21.7,50.2],[22.4,51.1],[23.3,51.8],[24.5,51.2],[25.2,50.3],[25.9,49.1],[26.3,47.9],[26.6,46.7],[26.9,45.4],[27.2,44.2],[28.0,43.3],[29.6,43.1],[29.4,40.6],[29.2,38.9],[29.1,37.5],[29.0,36.2],[28.9,35.0],[28.9,33.2],[28.9,31.9],[29.1,30.5],[29.5,29.4],[29.3,28.4],[29.8,28.0],[30.0,29.1],[29.5,30.7],[29.2,32.2],[29.2,33.3],[29.2,34.8],[29.4,36.6],[29.6,37.7],[29.7,39.0],[30.0,41.0],[30.3,42.4],[31.0,43.4],[31.9,42.6],[32.7,41.7],[33.6,40.7],[34.6,39.4],[35.4,38.6],[36.3,37.6],[37.0,36.6],[37.7,35.7],[38.8,34.0],[39.6,32.4],[40.2,30.8],[40.5,29.0],[40.6,27.3],[40.7,26.2],[39.8,25.3],[38.4,25.4],[36.0,25.6],[34.3,25.8],[33.1,25.9],[32.0,26.1],[30.2,26.4],[28.9,26.8],[27.9,27.4],[27.0,28.2],[26.3,29.3],[25.4,30.5],[24.4,31.4],[23.1,32.6],[22.2,33.3],[21.1,34.1],[19.9,35.1],[18.5,36.2],[16.8,37.5],[15.6,38.5],[14.6,39.4],[13.8,40.3],[13.0,41.6],[12.6,43.0],[12.3,44.3],[11.7,45.3],[10.8,46.3],[9.8,47.0],[8.8,47.7],[8.0,48.7],[7.3,49.3],[7.8,48.2],[9.2,46.9],[10.4,45.8],[11.2,45.0],[11.8,44.1],[12.2,42.9],[12.7,41.4],[13.2,40.4],[14.0,39.4],[15.1,38.4],[16.5,37.2],[17.8,36.2],[18.7,35.5],[19.7,34.7],[20.6,34.0],[21.8,33.1],[22.9,32.2],[23.9,31.3],[24.8,30.3],[25.6,29.4],[26.4,28.4],[27.5,27.3],[28.6,26.5],[29.9,25.9],[31.7,25.6],[32.8,25.5],[34.1,25.3],[35.6,25.2],[36.8,25.1],[38.7,25.0],[40.0,24.8],[41.1,24.5],[42.0,23.8],[42.9,22.3],[42.9,21.1],[42.2,20.3],[40.9,19.9],[39.2,20.0],[37.3,20.9],[36.3,21.4],[34.8,22.2],[33.6,22.7],[32.3,23.3],[31.0,23.8],[29.6,24.4],[28.3,25.0],[26.9,25.6],[25.8,26.1],[24.6,26.7],[23.5,27.4],[22.3,28.1],[21.1,28.8],[20.1,29.6],[19.2,30.5],[18.3,31.4],[17.2,32.3],[16.0,33.3],[15.1,34.0],[13.6,35.2],[12.4,36.2],[11.5,37.2],[10.8,38.1],[10.1,39.5],[9.8,40.7],[9.2,41.8],[8.6,42.9],[7.9,44.1],[7.3,45.5],[6.6,47.0],[5.9,48.6],[5.4,50.0],[4.9,51.6],[4.6,53.4],[4.5,55.3],[4.4,57.2],[4.6,59.0],[4.9,60.6],[5.2,61.7],[6.0,63.6],[7.1,65.1],[8.5,66.3],[10.1,67.0],[12.1,67.4],[14.5,67.5],[14.0,66.3]],
      [[95.3,51.7],[94.8,50.1],[94.3,48.9],[93.6,47.3],[92.7,45.3],[92.2,44.2],[91.6,42.9],[90.9,42.0],[89.9,41.3],[89.5,41.7],[89.1,41.9],[88.7,40.8],[88.3,39.5],[87.6,37.9],[86.8,36.7],[85.7,35.7],[84.3,34.9],[82.8,34.4],[81.5,34.1],[80.3,33.8],[80.0,33.4],[81.5,33.6],[82.7,33.9],[83.9,34.1],[83.3,33.0],[82.4,31.8],[81.3,30.9],[79.8,30.3],[78.6,30.1],[77.2,30.0],[75.9,29.8],[76.0,29.3],[77.3,29.3],[78.5,29.1],[78.4,28.2],[77.6,27.3],[76.5,26.6],[75.5,26.2],[74.3,25.9],[72.9,25.5],[71.6,24.8],[70.3,23.8],[69.4,23.1],[68.5,22.4],[67.5,21.8],[66.2,21.6],[65.0,21.9],[63.9,22.4],[62.9,23.1],[62.1,24.0],[61.3,25.0],[60.6,25.9],[59.9,26.8],[58.3,28.8],[60.6,30.2],[61.9,31.0],[63.1,31.5],[64.5,31.7],[65.8,31.8],[67.6,31.9],[69.4,32.1],[70.8,32.4],[71.9,32.7],[73.2,33.5],[74.1,34.4],[75.1,35.0],[76.8,35.4],[78.9,36.4],[80.1,37.1],[81.3,37.9],[82.5,38.7],[83.7,39.6],[84.8,40.5],[85.7,41.3],[87.0,42.8],[87.5,43.8],[88.7,44.3],[90.1,45.1],[91.1,46.0],[92.1,47.0],[92.9,48.1],[93.5,49.7],[93.8,50.8],[94.3,52.1],[95.0,53.0],[95.4,52.2],[95.3,51.7]],
      [[77.5,58.1],[77.5,56.9],[77.0,56.0],[75.8,55.8],[74.5,55.8],[73.0,55.7],[71.5,55.7],[70.3,55.6],[69.2,55.4],[69.4,54.9],[70.5,55.1],[71.8,55.3],[73.2,55.4],[74.5,55.3],[76.8,55.1],[77.6,51.7],[77.9,50.4],[78.4,48.9],[79.0,47.6],[79.8,46.3],[80.7,45.2],[81.4,44.2],[81.8,44.1],[81.2,45.1],[80.9,46.2],[80.7,47.1],[80.0,46.5],[79.2,47.7],[78.7,49.0],[78.2,50.8],[77.9,52.3],[77.6,53.6],[77.4,54.9],[77.7,55.0],[78.8,54.8],[80.2,54.8],[81.4,54.8],[82.9,54.9],[84.4,54.8],[85.6,54.6],[86.6,53.9],[87.2,52.9],[87.5,51.7],[87.9,50.5],[88.6,49.5],[88.4,50.2],[88.0,51.3],[87.8,52.6],[87.3,53.8],[86.4,54.7],[85.1,55.2],[83.8,55.2],[82.6,55.2],[81.1,55.2],[79.9,55.2],[78.8,55.2],[77.9,55.8],[77.9,57.1],[78.0,58.2],[77.8,59.3],[77.5,59.0],[77.5,58.1]],
      [[26.6,63.8],[26.2,62.9],[24.9,62.9],[23.5,62.9],[22.2,63.1],[20.6,63.2],[19.4,63.2],[18.3,63.3],[17.1,63.3],[15.2,63.2],[13.7,63.1],[12.5,62.9],[11.1,62.3],[10.3,61.5],[9.8,60.5],[8.8,60.6],[7.9,61.5],[8.0,63.0],[8.7,63.9],[9.9,64.2],[11.8,64.4],[13.2,64.5],[14.9,64.5],[17.0,64.5],[19.4,64.5],[20.9,64.5],[22.1,64.4],[24.0,64.4],[25.2,64.3],[26.4,64.0],[26.6,63.8]],
      [[88.4,64.6],[89.5,63.9],[90.1,62.7],[90.2,61.5],[90.3,61.1],[91.0,61.9],[92.3,61.7],[93.3,60.8],[93.6,59.6],[93.6,58.3],[93.6,57.1],[93.6,55.8],[93.3,54.5],[92.5,53.7],[91.2,53.5],[89.8,53.9],[89.8,53.5],[90.9,53.0],[92.2,53.1],[93.3,53.7],[93.9,54.8],[94.0,56.3],[94.0,58.1],[93.9,59.4],[93.7,60.8],[92.8,61.9],[91.7,62.5],[90.8,63.2],[89.9,63.9],[89.1,64.7],[88.0,64.9],[88.4,64.6]],
      [[21.9,71.3],[23.0,71.2],[24.1,70.9],[23.9,70.1],[22.5,70.0],[21.2,69.8],[20.1,69.5],[18.8,69.2],[17.5,68.9],[16.4,68.8],[15.1,68.9],[13.4,69.1],[12.1,69.4],[11.9,70.2],[13.1,71.2],[14.7,71.7],[16.4,71.7],[18.7,71.6],[20.2,71.5],[21.9,71.3]],
      [[64.2,61.9],[64.3,60.8],[65.2,60.2],[65.3,59.0],[65.6,59.1],[66.6,59.8],[68.0,59.9],[69.1,59.8],[70.6,59.7],[71.8,59.5],[73.0,59.1],[73.7,59.2],[72.6,59.7],[71.2,60.0],[69.7,60.2],[68.3,60.3],[66.9,60.5],[65.7,60.6],[64.8,61.0],[64.4,62.1],[64.2,62.6],[64.2,61.9]],
      [[24.3,69.3],[24.7,68.2],[23.6,67.9],[22.0,67.6],[20.4,67.1],[19.1,66.5],[18.1,65.7],[17.1,65.1],[15.8,65.0],[14.6,65.1],[14.5,66.3],[15.1,67.4],[16.3,68.0],[17.5,68.3],[19.1,68.8],[20.6,69.2],[21.9,69.5],[23.1,69.7],[24.3,69.3]],
      [[66.5,42.9],[66.9,41.8],[66.9,40.3],[66.8,39.2],[66.4,38.1],[66.0,37.0],[65.5,35.8],[65.2,34.6],[65.8,33.6],[66.2,33.9],[65.9,35.1],[66.2,36.3],[66.7,37.5],[67.1,38.8],[67.3,40.0],[67.3,41.3],[67.1,42.4],[66.7,43.5],[66.3,43.3],[66.5,42.9]],
      [[40.1,81.4],[41.3,80.9],[42.3,80.3],[43.2,79.6],[41.7,79.6],[40.3,79.4],[39.3,78.9],[36.6,77.2],[35.8,78.1],[34.9,78.9],[33.9,79.4],[34.2,80.5],[35.5,81.3],[37.1,81.6],[38.3,81.7],[39.5,81.5],[40.1,81.4]],
      [[39.3,75.5],[38.5,74.8],[37.4,74.0],[36.3,73.3],[35.2,72.4],[34.3,71.5],[33.7,70.5],[33.6,69.6],[34.3,70.6],[34.9,71.5],[35.9,72.4],[37.2,73.4],[38.2,74.1],[39.2,74.9],[40.0,75.6],[40.8,76.5],[40.0,76.1],[39.3,75.5]],
    ];

    const insideBrain = (x, y) => {
      let hit = false;
      for (let i = 0, j = BRAIN_OUTLINE_PTS.length - 1; i < BRAIN_OUTLINE_PTS.length; j = i, i += 1) {
        const [xi, yi] = BRAIN_OUTLINE_PTS[i];
        const [xj, yj] = BRAIN_OUTLINE_PTS[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
      }
      return hit;
    };

    const SULCI_PTS = BRAIN_SULCI.flat();

    const nearSulcus = (x, y) => {
      for (let i = 0; i < SULCI_PTS.length; i += 1) {
        const p = SULCI_PTS[i];
        const dx = p[0] - x;
        const dy = p[1] - y;
        if (dx * dx + dy * dy < 5.5) return true;
      }
      return false;
    };

    /* 粒子云：整颗脑子由光点堆出来，沟回附近更密，于是折痕能被看出来。 */
    const BRAIN_PARTICLES = (() => {
      let seed = 20261107;
      const rand = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
      };
      const out = [];
      let guard = 0;
      while (out.length < 300 && guard < 300000) {
        guard += 1;
        const x = rand() * 100;
        const y = rand() * 100;
        if (!insideBrain(x, y)) continue;
        if (!nearSulcus(x, y) && rand() > 0.16) continue;
        const roll = rand();
        out.push({
          x,
          y,
          r: roll < 0.07 ? 1.25 : roll < 0.35 ? 0.85 : 0.58,
          color: roll < 0.07 ? '#93c5fd' : roll < 0.35 ? '#2563eb' : '#1d4ed8',
          bright: roll < 0.07,
          dur: (2.6 + rand() * 3.4).toFixed(2),
          delay: (rand() * 4).toFixed(2),
        });
      }
      return out;
    })();

    const pathOf = (pts) => pts
      .map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`)
      .join(' ');

    const OUTLINE_PATH = `${pathOf(BRAIN_OUTLINE_PTS)} Z`;

    function BrainGlyph({ size = 96 } = {}) {
      const glow = 'url(#dshBrainGlow)';

      const particles = BRAIN_PARTICLES.map((p, index) => h('circle', {
        key: `p-${index}`,
        cx: p.x.toFixed(2),
        cy: p.y.toFixed(2),
        r: p.r,
        fill: p.color,
        filter: p.bright ? glow : undefined,
        style: {
          animation: `dshBrainTwinkle ${p.dur}s ease-in-out ${p.delay}s infinite`,
        },
      }));

      // 沟回：淡淡的折痕线，是"皮层"而不是电信号。
      const sulci = BRAIN_SULCI.map((pts, index) => h('path', {
        key: `s-${index}`,
        d: pathOf(pts),
        fill: 'none',
        stroke: '#3b82f6',
        strokeOpacity: 0.5,
        strokeWidth: 0.55,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }));

      // 沿真实轮廓点粒子读出脑形：稀疏一些，颜色和内部同一套色阶，
      // 只是偶尔亮一颗，避免整圈都比中间浅造成的"描边感"。
      // 沿轮廓取点，步长随机（4–10 个点一颗），避免边缘出现等距的"项链"。
      const rimPts = (() => {
        let seed = 991;
        const rand = () => {
          seed = (seed * 1103515245 + 12345) & 0x7fffffff;
          return seed / 0x7fffffff;
        };
        const out = [];
        let i = 0;
        while (i < BRAIN_OUTLINE_PTS.length) {
          out.push(BRAIN_OUTLINE_PTS[i]);
          i += 4 + Math.floor(rand() * 7);
        }
        return out;
      })();
      const rim = rimPts.map(([x, y], index) => {
        const t = ((index * 2654435761) % 1000) / 1000;
        // 只在内部色阶上下浮动一点：略浅 / 同色 / 略深，不拉开对比。
        return h('circle', {
          key: `rim-${index}`,
          cx: x.toFixed(2),
          cy: y.toFixed(2),
          r: t < 0.33 ? 0.85 : t < 0.7 ? 0.75 : 0.65,
          fill: t < 0.33 ? '#3b82f6' : t < 0.7 ? '#2563eb' : '#1d4ed8',
          opacity: 0.85,
        });
      });

      // 金属反光：一条斜向高光从左上方扫到右下方，循环往复。
      // 裁剪挂在不动的那层上，位移只作用于矩形，光带才不会跑出脑形。
      const sheen = h('g', {
        key: 'sheen',
        clipPath: 'url(#dshBrainClip)',
        style: { mixBlendMode: 'screen' },
      }, h('rect', {
        key: 'rect',
        x: -100,
        y: -100,
        width: 300,
        height: 300,
        fill: 'url(#dshBrainSheen)',
        opacity: 0.95,
      }, h('animateTransform', {
        key: 'move',
        attributeName: 'transform',
        type: 'translate',
        values: '-70 -70; 70 70',
        dur: '3.2s',
        repeatCount: 'indefinite',
      })));

      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 100 100',
        'aria-hidden': true,
        style: { display: 'block', flex: '0 0 auto', overflow: 'visible' },
      }, [
        h('defs', { key: 'defs' }, [
          h('filter', {
            key: 'glow',
            id: 'dshBrainGlow',
            x: '-60%',
            y: '-60%',
            width: '220%',
            height: '220%',
          }, [
            h('feGaussianBlur', { key: 'blur', stdDeviation: '1.4', result: 'blur' }),
            h('feMerge', { key: 'merge' }, [
              h('feMergeNode', { key: 'n1', in: 'blur' }),
              h('feMergeNode', { key: 'n2', in: 'SourceGraphic' }),
            ]),
          ]),
          h('radialGradient', { key: 'halo', id: 'dshBrainHalo' }, [
            h('stop', { key: 's1', offset: '0%', stopColor: '#2b7fff', stopOpacity: '0.2' }),
            h('stop', { key: 's2', offset: '70%', stopColor: '#2b7fff', stopOpacity: '0.07' }),
            h('stop', { key: 's3', offset: '100%', stopColor: '#2b7fff', stopOpacity: '0' }),
          ]),
          h('clipPath', { key: 'clip', id: 'dshBrainClip' }, h('path', {
            key: 'p',
            d: OUTLINE_PATH,
          })),
          h('linearGradient', {
            key: 'sheenGrad',
            id: 'dshBrainSheen',
            gradientUnits: 'userSpaceOnUse',
            x1: '0',
            y1: '0',
            x2: '100',
            y2: '100',
          }, [
            h('stop', { key: 'a', offset: '0%', stopColor: '#ffffff', stopOpacity: '0' }),
            h('stop', { key: 'b', offset: '40%', stopColor: '#ffffff', stopOpacity: '0' }),
            h('stop', { key: 'c', offset: '47%', stopColor: '#ffffff', stopOpacity: '0.62' }),
            h('stop', { key: 'd', offset: '53%', stopColor: '#ffffff', stopOpacity: '0.62' }),
            h('stop', { key: 'e', offset: '60%', stopColor: '#ffffff', stopOpacity: '0' }),
            h('stop', { key: 'f', offset: '100%', stopColor: '#ffffff', stopOpacity: '0' }),
          ]),
        ]),
        h('circle', {
          key: 'halo',
          cx: 50,
          cy: 50,
          r: 48,
          fill: 'url(#dshBrainHalo)',
          style: { animation: 'dshBrainHalo 3.4s ease-in-out infinite' },
        }),
        h('g', {
          key: 'cloud',
          style: { transformOrigin: '50px 50px', animation: 'dshBrainBreath 4.6s ease-in-out infinite' },
        }, [
          ...sulci,
          ...particles,
          ...rim,
        ]),
        sheen,
      ]);
    }

    function MemorySpinner() {
      const [writing, setWriting] = useState(null);
      const [now, setNow] = useState(() => Date.now());
      const [holdUntil, setHoldUntil] = useState(0);

      useEffect(() => {
        if (!writing) return;
        const started = Number(writing.since) || Date.now();
        setHoldUntil((prev) => Math.max(prev, started + 1400));
      }, [writing]);

      useEffect(() => {
        let alive = true;
        let pollTimer = null;
        let clockTimer = null;

        const tick = async () => {
          try {
            const response = await fetch('/dsh-brain/activity', { cache: 'no-store' });
            if (!response.ok) throw new Error(String(response.status));
            const data = await response.json();
            if (!alive) return;
            setWriting((prev) => {
              const next = data?.writing ?? null;
              if (prev && !next) {
                window.dispatchEvent(new Event('dsh-brain-captured'));
              }
              return next;
            });
          } catch {
            if (alive) setWriting(null);
          }
        };

        tick();
        pollTimer = setInterval(tick, ACTIVITY_POLL_MS);
        clockTimer = setInterval(() => setNow(Date.now()), 100);

        return () => {
          alive = false;
          if (pollTimer) clearInterval(pollTimer);
          if (clockTimer) clearInterval(clockTimer);
        };
      }, []);

      if (!writing && now >= holdUntil) return null;

      const started = Number(writing?.since) || Math.max(0, holdUntil - 1400) || now;
      const elapsed = Math.max(0, Math.min(1400, now - started));
      const percent = Math.max(4, Math.min(100, (elapsed / 1400) * 100));

      return h('div', {
        style: {
          ...BACKDROP,
          zIndex: 2147483100,
          background: 'rgba(0, 0, 0, 0.28)',
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
          pointerEvents: 'none',
        },
        'aria-live': 'polite',
      }, [
        h('style', { key: 'kf' }, BRAIN_KEYFRAMES),
        h('div', {
          key: 'brain',
          style: {
            position: 'fixed', left: '50%', top: '50%',
            transform: 'translate(-50%, -50%)',
            opacity: 0.96,
            pointerEvents: 'none',
            zIndex: 1,
          },
        }, h(BrainGlyph, { size: 220 })),
        h('div', {
          key: 'progress',
          style: {
            position: 'fixed', left: '50%', top: 'calc(50% + 150px)',
            transform: 'translateX(-50%)',
            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px',
            pointerEvents: 'none',
            zIndex: 2,
            color: 'var(--dsw-alias-label-primary)',
          },
        }, [
          h('div', { key: 'label', style: { fontSize: '13px', fontWeight: 600, letterSpacing: '.04em' } }, '正在添加记忆'),
          h('span', { key: 'detail', style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } }, writing?.label || '写入第二大脑并更新索引'),
          h('div', { key: 'bar', style: { width: '200px', height: '4px', borderRadius: '999px', background: 'rgba(148,163,184,.28)', overflow: 'hidden' } }, [
            h('div', { key: 'fill', style: { height: '100%', width: percent + '%', borderRadius: '999px', background: 'linear-gradient(90deg,#2563eb,#38bdf8)', transition: 'width 200ms linear' } }),
          ]),
        ]),
      ]);
    }

    /* ------------------------------------------- 启动回顾：期间更新的记忆 */

    const REVIEW_KEYFRAMES = '@keyframes dshReviewLoop{0%{transform:translateY(0)}88%{transform:translateY(-100%)}88.01%{transform:translateY(100%)}100%{transform:translateY(0)}}';

    const REVIEW_OVERLAY = {
      position: 'fixed',
      inset: '0',
      zIndex: 2147482600,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '12px',
      padding: '32px',
      background: 'rgba(0, 0, 0, 0.42)',
      backdropFilter: 'blur(14px)',
      WebkitBackdropFilter: 'blur(14px)',
      cursor: 'pointer',
      color: 'var(--dsw-alias-label-primary)',
      fontFamily: 'inherit',
    };

    const REVIEW_ROLL = {
      width: 'min(440px, 80vw)',
      height: 'min(240px, 34vh)',
      overflow: 'hidden',
      borderRadius: '14px',
      border: '1px solid var(--dsw-alias-border-l)',
      background: 'rgba(10, 14, 24, 0.55)',
      padding: '12px 18px',
      maskImage: 'linear-gradient(to bottom, transparent, #000 14%, #000 86%, transparent)',
      WebkitMaskImage: 'linear-gradient(to bottom, transparent, #000 14%, #000 86%, transparent)',
    };

    const REVIEW_ROW = {
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      padding: '7px 0',
      fontSize: '13px',
      lineHeight: '1.4',
      color: 'var(--dsw-alias-label-secondary)',
    };

    const REVIEW_DOT = {
      width: '5px',
      height: '5px',
      borderRadius: '50%',
      background: '#38bdf8',
      flex: '0 0 auto',
      boxShadow: '0 0 6px rgba(56, 189, 248, 0.9)',
    };

    function ReviewOverlay() {
      const [data, setData] = useState(null);
      const [closed, setClosed] = useState(false);

      useEffect(() => {
        let alive = true;
        let attempt = 0;
        // 宿主刚启动时路由可能还没挂上，重试几次，别把回顾弄丢
        const load = () => {
          fetch('/dsh-brain/review', { cache: 'no-store' })
            .then((response) => (response.ok ? response.json() : null))
            .then((payload) => {
              if (!alive) return;
              if (payload && Array.isArray(payload.items) && payload.items.length) {
                const seenKey = 'dsh-brain-review-seen';
                const markAt = String(payload.markAt ?? payload.since ?? '');
                let seen = '';
                try { seen = window.localStorage.getItem(seenKey) || ''; } catch { /* 忽略 */ }
                if (markAt && seen === markAt) return;
                try { window.localStorage.setItem(seenKey, markAt); } catch { /* 忽略 */ }
                setData(payload);
                return;
              }
              if (!payload && attempt < 4) {
                attempt += 1;
                setTimeout(load, 900 * attempt);
              }
            })
            .catch(() => {
              if (!alive) return;
              if (attempt < 4) {
                attempt += 1;
                setTimeout(load, 900 * attempt);
              }
            });
        };
        load();
        return () => {
          alive = false;
        };
      }, []);

      if (!data || closed) return null;

      const rows = data.items.map((item, index) => h('div', {
        key: `a-${index}`,
        style: REVIEW_ROW,
      }, [
        h('span', { key: 'dot', style: REVIEW_DOT }),
        h('span', { key: 'text' }, String(item.rel || '').replace(/\.md$/i, '')),
      ]));
      // 单份列表：滚出视野后从下方回到开头，不复制条目
      const needLoop = rows.length >= 4;
      const loopDuration = Math.max(14, rows.length * 2.4);

      return h('div', {
        style: REVIEW_OVERLAY,
        role: 'presentation',
        onClick: () => setClosed(true),
      }, [
        h('style', { key: 'kf' }, REVIEW_KEYFRAMES),
        h(BrainGlyph, { key: 'brain', size: 150 }),
        h('div', {
          key: 'title',
          style: { fontSize: '14px', fontWeight: '600' },
        }, data.total > data.items.length
          ? `本次期间更新了 ${data.total} 条记忆（这里显示最近 ${data.items.length} 条）`
          : `本次期间更新了 ${data.total} 条记忆`),
        h('div', { key: 'roll', style: REVIEW_ROLL }, h('div', {
          key: 'track',
          style: {
            animation: needLoop ? `dshReviewLoop ${loopDuration}s linear infinite` : 'none',
          },
        }, rows)),
        h('div', {
          key: 'hint',
          style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-tertiary)' },
        }, '点击任意位置关闭'),
      ]);
    }
    /* ------------------------------------------------ 联想场（点状态灯进入） */

    const SPACE_KEYFRAMES = '@keyframes dshBrainFade{from{opacity:0}to{opacity:1}}'
      + '@keyframes dshBrainRise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}'
      + '@keyframes dshBrainRow{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}'
      + '@keyframes dshBrainSlide{0%{transform:translateX(-100%)}100%{transform:translateX(320%)}}'
      + '@keyframes dshBrainArena{from{opacity:0;transform:scale(.965) translateY(10px);filter:blur(7px)}to{opacity:1;transform:none;filter:blur(0)}}'
      + '@keyframes dshBrainCRT{0%{transform:scaleY(.012);opacity:.25;filter:brightness(2.2)}55%{transform:scaleY(1.015);opacity:1;filter:brightness(1)}100%{transform:scaleY(1);opacity:1}}';

    const SPACE_INPUT_CSS = '.dsh-brain-input::placeholder{color:rgba(203,213,225,.75);opacity:1}'
      + '.dsh-brain-input.on-paper::placeholder{color:rgba(100,116,139,.85)}'

    const spaceTime = (ms) => {
      if (!ms) return '';
      const d = new Date(ms);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    // 出错时把错误留在浮层里，而不是让整个组件树被卸载。
    class BrainErrorBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }

      static getDerivedStateFromError(error) {
        return { error };
      }

      componentDidCatch(error, info) {
        console.error('[dsh-brain] render failed:', error, info);
      }

      render() {
        if (this.state.error) {
          if (this.props.inline) {
            return h('span', {
              title: String(this.state.error?.message ?? this.state.error),
              style: { fontSize: '10px', color: '#dc2626', opacity: .85, whiteSpace: 'nowrap' },
            }, '第二大脑出错');
          }
          return h('div', {
            style: {
              position: 'fixed',
              inset: '0',
              zIndex: 2147482600,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(8,12,20,.9)',
              color: '#fecaca',
              font: 'inherit',
              fontSize: '13px',
              padding: '40px',
            },
          }, [
            h('div', { key: 'box', style: { maxWidth: '620px', lineHeight: 1.8 } }, [
              h('div', { key: 't', style: { fontWeight: 600, marginBottom: '8px', color: '#fca5a5' } }, '第二大脑出错了'),
              h('div', { key: 'm', style: { whiteSpace: 'pre-wrap', opacity: .9 } }, String(this.state.error?.message ?? this.state.error)),
              h('div', {
                key: 'hint',
                style: { marginTop: '14px', fontSize: '12px', opacity: .7 },
              }, '按 Esc 关闭，或刷新页面后重试；完整堆栈在控制台里。'),
            ]),
          ]);
        }
        return this.props.children;
      }
    }

    function StatusLampSafe() {
      return h(BrainErrorBoundary, { inline: true }, h(StatusLamp));
    }

    function ConfirmModalSafe() {
      return h(BrainErrorBoundary, null, h(ConfirmModal));
    }

    function MemorySpinnerSafe() {
      return h(BrainErrorBoundary, null, h(MemorySpinner));
    }

    function ReviewOverlaySafe() {
      return h(BrainErrorBoundary, null, h(ReviewOverlay));
    }

    function ExplainPopoverSafe() {
      return h(BrainErrorBoundary, null, h(ExplainPopover));
    }

    function BrainExplorerSafe() {
      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') window.dispatchEvent(new Event('dsh-brain-close'));
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
      }, []);
      return h(BrainErrorBoundary, null, h(BrainExplorer));
    }

    function BrainExplorer() {
      const [open, setOpen] = useState(false);
      const [visible, setVisible] = useState(false);

      const [recent, setRecent] = useState([]);
      const [focus, setFocus] = useState(null);
      const [neighbors, setNeighbors] = useState([]);
      const [note, setNote] = useState(null);
      const [trail, setTrail] = useState([]);
      const [hover, setHover] = useState(null);
      const [query, setQuery] = useState('');
      const [busy, setBusy] = useState(false);
      const [message, setMessage] = useState('');
      const [hits, setHits] = useState([]);
      const [history, setHistory] = useState([]);
      const [catalog, setCatalog] = useState([]);
      const [folders, setFolders] = useState({});
      const [showAll, setShowAll] = useState(false);
      const scrollRef = useRef(null);
      const [selected, setSelected] = useState(null);
      const [memory, setMemory] = useState(null);
      const [memoryOpen, setMemoryOpen] = useState(false);
      const [expanded, setExpanded] = useState(null);
      const [toast, setToast] = useState('');
      const viewKey = showAll ? 'all' : focus ? 'assoc' : 'hits';
      const [viewVisible, setViewVisible] = useState(true);
      const [batch, setBatch] = useState(0);

      useEffect(() => {
        const onOpen = () => {
          setShowAll(false);
          setFocus(null);
          setNeighbors([]);
          setNote(null);
          setTrail([]);
          setSelected(null);
          setMessage('');
          setOpen(true);
        };

        const onClose = () => {
          setMemoryOpen(false);
          setOpen(false);
        };
        window.addEventListener('dsh-brain-close', onClose);
        window.addEventListener('dsh-brain-open', onOpen);
        return () => {
          window.removeEventListener('dsh-brain-open', onOpen);
          window.removeEventListener('dsh-brain-close', onClose);
        };
      }, []);

      useEffect(() => {
        if (!open) {
          setVisible(false);
          return undefined;
        }
        const id = requestAnimationFrame(() => requestAnimationFrame(() => setVisible(true)));
        return () => cancelAnimationFrame(id);
      }, [open]);

      // 全部记忆视图里按 Shift 切到记忆场
      useEffect(() => {
        if (!open || !showAll) return undefined;
        const onDown = (event) => {
          if (event.key !== 'Shift' || event.repeat) return;
          if (event.isComposing) return;
          if (event.ctrlKey || event.altKey || event.metaKey) return;
          const target = event.target;
          if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;
          event.preventDefault();
          window.dispatchEvent(new Event('dsh-brain-memory-field'));
        };
        window.addEventListener('keydown', onDown);
        return () => window.removeEventListener('keydown', onDown);
      }, [open, showAll]);

      // 每次换视图（最近的想法 / 相似联想 / 全部记忆）都从透明渐显。
      useEffect(() => {
        setViewVisible(false);
        const id = requestAnimationFrame(() => {
          requestAnimationFrame(() => setViewVisible(true));
        });
        return () => cancelAnimationFrame(id);
      }, [viewKey]);

      const close = () => {
        setVisible(false);
        setTimeout(() => setOpen(false), 260);
      };

      useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') close();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
      }, [open]);

      useEffect(() => {
        if (!open) return undefined;
        let alive = true;
        fetch('/dsh-brain/notes', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((payload) => {
            if (alive && Array.isArray(payload?.notes)) setCatalog(payload.notes);
          })
          .catch(() => {});
        fetch('/dsh-brain/status', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((payload) => {
            if (!alive) return;
            if (Array.isArray(payload?.lastHits)) setHits(payload.lastHits);
            if (Array.isArray(payload?.recallHistory)) setHistory(payload.recallHistory);
          })
          .catch(() => {});
        fetch('/dsh-brain/tree', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((payload) => {
            if (!alive || !payload) return;
            const flat = [];
            for (const source of payload.sources ?? []) {
              for (const item of source.notes ?? []) {
                flat.push({ path: item.rel, title: item.title, mtime: item.mtime });
              }
            }
            flat.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0));
            setRecent(flat.slice(0, 12));
          })
          .catch(() => {});
        return () => {
          alive = false;
        };
      }, [open]);

      const goTo = async (path, title) => {
        setFocus({ path, title });
        setNeighbors([]);
        setNote(null);
        setBusy(true);
        setMessage('');
        try {
          const [nb, nt] = await Promise.all([
            fetch(`/dsh-brain/neighbors?path=${encodeURIComponent(path)}&k=10`, { cache: 'no-store' })
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null),
            fetch(`/dsh-brain/note?path=${encodeURIComponent(path)}`, { cache: 'no-store' })
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null),
          ]);
          setNeighbors(nb?.neighbors ?? []);
          setNote(nt?.text ? nt : null);
          setBatch((n) => n + 1);
          if (!(nb?.neighbors ?? []).length) setMessage('这条记忆还没有明显的近邻');
        } catch (error) {
          setMessage('打开失败：' + String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };

      // 文件夹模式：只打开文本，不做联想。
      const openNote = async (path, title) => {
        if (!path) return;
        setSelected({ path, title });
        setFocus(null);
        setNeighbors([]);
        setMessage('');
        setNote(null);
        try {
          const nt = await fetch(`/dsh-brain/note?path=${encodeURIComponent(path)}`, { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);
          setNote(nt?.text ? nt : null);
        } catch {
          setNote(null);
        }
      };

      const openMemory = async (path) => {
        setMemoryOpen(true);
        setArena(null);
        setTutor(null);
        setMemory(null);
        try {
          const response = await fetch(`/dsh-brain/memory?path=${encodeURIComponent(path)}`, { cache: 'no-store' });
          if (!response.ok) {
            setMemory({ points: [], done: 0, total: 0, percent: 0, average: 0, error: `接口返回 ${response.status}（Host 是否已重启？）` });
            return;
          }
          const data = await response.json();
          setMemory(data);
          loadActive(path);
        } catch (error) {
          setMemory({ points: [], done: 0, total: 0, percent: 0, average: 0, error: String(error?.message ?? error) });
        }
      };

      const [tutor, setTutor] = useState(null);
      const [doneList, setDoneList] = useState(null);
      const [historyOpen, setHistoryOpen] = useState(false);
      const [historyExpanded, setHistoryExpanded] = useState('');

      const [historyChapter, setHistoryChapter] = useState('');

      const [activeSessions, setActiveSessions] = useState([]);

      const loadActive = async (notePath) => {
        try {
          const response = await fetch(`/dsh-brain/tutor/active?path=${encodeURIComponent(notePath)}`, { cache: 'no-store' });
          const data = await readJson(response);
          setActiveSessions(data?.items ?? []);
        } catch {
          setActiveSessions([]);
        }
      };

      const resumeSession = (item) => {
        setHistoryOpen(false);
        setDoneList(null);
        setArena(item.chapterId);
        const hasQuestion = Boolean(item.question && String(item.question).trim());
        const hasCritique = Boolean(item.critique && String(item.critique).trim());
        if (!hasQuestion && !hasCritique) {
          // 会话里只剩层数，没有题目：当场重新出题
          askTopic({ id: item.topicId, text: item.topic });
          return;
        }
        setTutor({
          topicId: item.topicId,
          text: item.topic,
          question: hasQuestion ? item.question : '',
          answer: '',
          reply: '',
          reference: '',
          critique: hasCritique ? item.critique : '',
          awaitingNext: !hasQuestion && hasCritique,
          hints: [],
          score: null,
          turns: item.turns ?? [],
          layer: item.layer ?? 1,
          busy: false,
          error: '',
        });
      };

      const openHistory = async (chapterTitle) => {
        setHistoryChapter(chapterTitle ?? '');
        setHistoryOpen(true);
        setDoneList({ items: [] });
        try {
          const response = await fetch(`/dsh-brain/memory/history?path=${encodeURIComponent(memory?.path ?? '')}`, { cache: 'no-store' });
          const data = await readJson(response);
          setDoneList(data);
        } catch (error) {
          setDoneList({ items: [], error: String(error?.message ?? error) });
        }
      };
      const [arena, setArena] = useState(null);
      const [quiz, setQuiz] = useState(null);
      const [chooser, setChooser] = useState(null);

      const startQuiz = async (chapter) => {
        const topic = chapter.topics?.[0];
        if (!topic) return;
        setQuiz({ chapterTitle: chapter.title, pointId: topic.id, busy: true, questions: [], index: 0, picked: null, answers: [], error: '' });
        try {
          const response = await fetch('/dsh-brain/quiz', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: memory?.path, pointId: topic.id }),
          });
          const data = await readJson(response);
          if (!data.ok) throw new Error(data.error || '出题失败');
          setQuiz({ chapterTitle: chapter.title, pointId: topic.id, busy: false, questions: data.questions ?? [], index: 0, picked: null, answers: [], error: '' });
        } catch (error) {
          setQuiz({ chapterTitle: chapter.title, pointId: topic.id, busy: false, questions: [], index: 0, picked: null, answers: [], error: String(error?.message ?? error) });
        }
      };

      const answerQuiz = (choice) => {
        if (!quiz || quiz.picked !== null || quiz.finished) return;
        setQuiz({ ...quiz, picked: choice });
      };

      const nextQuiz = async () => {
        if (!quiz || quiz.picked === null) return;
        const current = quiz.questions[quiz.index];
        const answers = [...quiz.answers, { picked: quiz.picked, answer: current.answer }];
        if (quiz.index + 1 < quiz.questions.length) {
          setQuiz({ ...quiz, answers, index: quiz.index + 1, picked: null });
          return;
        }
        const correct = answers.filter((row) => row.picked === row.answer).length;
        setQuiz({ ...quiz, answers, finished: { correct, total: answers.length } });
        try {
          await fetch('/dsh-brain/quiz/submit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              path: memory?.path,
              pointId: quiz.pointId,
              correct,
              total: answers.length,
              detail: answers.map((answer, index) => {
                const question = quiz.questions[index];
                if (!question) return null;
                return {
                  q: question.q,
                  correct: question.options[question.answer] ?? '',
                  picked: question.options[answer.picked] ?? '',
                };
              }).filter(Boolean),
            }),
          });
        } catch {
          /* 记分失败不影响结果展示 */
        }
      };

      const renderQuiz = () => (h('div', {
                        key: 'quiz-panel',
                        style: {
                          flexShrink: 0,
                          marginBottom: '10px',
                          padding: '12px 14px',
                          borderRadius: '10px',
                          border: '1px solid rgba(180,83,9,.25)',
                          background: 'rgba(255,251,235,.9)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '9px',
                        },
                      }, [
                        h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: '10px' } }, [
                          h('span', { key: 't', style: { flex: '1 1 auto', fontSize: '12px', fontWeight: 600, color: '#92400e' } },
                            '选择题 · ' + quiz.chapterTitle),
                          h('span', {
                            key: 'x',
                            onClick: () => setQuiz(null),
                            style: { cursor: 'pointer', fontSize: '11.5px', color: '#94a3b8' },
                          }, quiz.busy ? '取消' : '删除'),
                        ]),
                        quiz.busy
                          ? h('div', { key: 'b', style: { fontSize: '12px', color: '#92400e' } }, '正在出题…（约 20–40 秒）')
                          : null,
                        quiz.error
                          ? h('div', { key: 'e', style: { fontSize: '12px', color: '#b91c1c' } }, quiz.error)
                          : null,
                        quiz.finished
                          ? h('div', { key: 'f', style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, [
                            h('div', {
                              key: 'again',
                              style: { display: 'flex', gap: '10px', alignItems: 'center' },
                            }, [
                              h('span', {
                                key: 'n',
                                onClick: () => {
                                  const chapter = (memory.chapters ?? []).find((row) => row.title === quiz.chapterTitle);
                                  setQuiz(null);
                                  if (chapter) startChapter(chapter);
                                },
                                style: { cursor: 'pointer', fontSize: '12px', fontWeight: 600, color: '#0284c7', textDecoration: 'underline', textUnderlineOffset: '3px' },
                              }, '继续强化下一话题'),
                              h('span', {
                                key: 'r',
                                onClick: () => {
                                  const chapter = (memory.chapters ?? []).find((row) => row.title === quiz.chapterTitle);
                                  if (chapter) startQuiz(chapter);
                                },
                                style: { cursor: 'pointer', fontSize: '12px', color: '#94a3b8' },
                              }, '再出一套'),
                            ]),
                            h('div', { key: 's', style: { fontSize: '15px', fontWeight: 700, color: '#92400e' } },
                              '得分 ' + Math.round((quiz.finished.correct / quiz.finished.total) * 100) + ' 分（' + quiz.finished.correct + '/' + quiz.finished.total + '）'),
                            ...quiz.questions.map((row, index) => {
                              const answer = quiz.answers[index];
                              const right = answer && answer.picked === row.answer;
                              return h('div', { key: 'r-' + index, style: { fontSize: '11.5px', lineHeight: 1.7, color: right ? '#047857' : '#b45309' } },
                                (right ? '✓ ' : '✗ ') + (index + 1) + '. ' + row.q + ' —— 正确：' + row.options[row.answer]);
                            }),
                          ])
                          : (quiz.questions.length
                            ? h('div', { key: 'q', style: { display: 'flex', flexDirection: 'column', gap: '7px' } }, [
                              h('div', { key: 'meta', style: { fontSize: '11px', color: '#a16207' } },
                                '第 ' + (quiz.index + 1) + ' / ' + quiz.questions.length + ' 题'),
                              h('div', { key: 'text', style: { fontSize: '13px', lineHeight: 1.75, color: '#0f172a' } },
                                quiz.questions[quiz.index].q),
                              ...quiz.questions[quiz.index].options.map((option, index) => {
                                const current = quiz.questions[quiz.index];
                                const revealed = quiz.picked !== null;
                                const isRight = index === current.answer;
                                const isPicked = index === quiz.picked;
                                const color = revealed
                                  ? (isRight ? '#047857' : (isPicked ? '#b91c1c' : '#94a3b8'))
                                  : '#0f172a';
                                return h('div', {
                                  key: 'o-' + index,
                                  onClick: () => answerQuiz(index),
                                  style: {
                                    padding: '7px 10px',
                                    borderRadius: '7px',
                                    border: '1px solid ' + (revealed && isRight ? 'rgba(4,120,87,.45)' : (revealed && isPicked ? 'rgba(185,28,28,.45)' : 'rgba(15,23,42,.12)')),
                                    background: revealed && isRight ? 'rgba(4,120,87,.08)' : (revealed && isPicked ? 'rgba(185,28,28,.06)' : '#ffffff'),
                                    color,
                                    fontSize: '12.5px',
                                    lineHeight: 1.6,
                                    cursor: revealed ? 'default' : 'pointer',
                                  },
                                }, String.fromCharCode(65 + index) + '. ' + option);
                              }),
                              quiz.picked !== null
                                ? h('div', { key: 'why', style: { display: 'flex', flexDirection: 'column', gap: '7px' } }, [
                                  h('div', { key: 'w', style: { fontSize: '11.5px', lineHeight: 1.7, color: '#0c4a6e', background: '#ffffff', borderRadius: '6px', padding: '6px 9px', border: '1px solid rgba(56,189,248,.3)' } },
                                    quiz.questions[quiz.index].why),
                                  h('button', {
                                    key: 'n',
                                    onClick: () => nextQuiz(),
                                    style: {
                                      alignSelf: 'flex-start',
                                      fontSize: '12px',
                                      fontWeight: 600,
                                      padding: '6px 16px',
                                      borderRadius: '999px',
                                      border: 'none',
                                      cursor: 'pointer',
                                      color: '#ffffff',
                                      background: '#b45309',
                                    },
                                  }, quiz.index + 1 < quiz.questions.length ? '下一题' : '看结果'),
                                ])
                                : null,
                            ])
                            : null),
                      ]));

      const readJson = async (response) => {
        const text = await response.text();
        try {
          return JSON.parse(text);
        } catch {
          throw new Error(text.slice(0, 120) || ('HTTP ' + response.status));
        }
      };

      const askTopic = async (topic) => {
        setTutor({ topicId: topic.id, text: topic.text, question: '', answer: '', reply: '', reference: '', hints: [], turns: [], score: null, layer: 1, busy: true, error: '' });
        try {
          const response = await fetch('/dsh-brain/tutor', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: memory?.path, pointId: topic.id }),
          });
          const data = await readJson(response);
          if (!data.ok) throw new Error(data.error || '提问失败');
          setTutor({ topicId: topic.id, text: topic.text, question: data.question ?? '', answer: '', reply: '', reference: '', hints: [], turns: [], score: null, layer: data.layer ?? 1, busy: false, error: '' });
        } catch (error) {
          setTutor({ topicId: topic.id, text: topic.text, question: '', answer: '', reply: '', score: null, layer: 1, busy: false, error: String(error.message || error) });
        }
      };

      const startChapter = (chapter) => {
        setArena(chapter.id);
        const next = chapter.topics.find((topic) => topic.score === null) ?? chapter.topics[0];
        if (next) askTopic(next);
      };

      const nextInChapter = (chapterId, updated) => {
        const chapter = (updated?.chapters ?? memory?.chapters ?? []).find((row) => row.id === chapterId);
        if (!chapter) { setArena(null); return; }
        const remaining = chapter.topics.find((topic) => topic.score === null);
        if (remaining) { askTopic(remaining); return; }
        setArena(null);
      };

      const retryLayer = async () => {
        if (!tutor) return;
        setTutor({ ...tutor, busy: true, error: '' });
        try {
          const response = await fetch('/dsh-brain/tutor', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: memory?.path, pointId: tutor.topicId, retry: true, turns: tutor.turns ?? [], question: tutor.question }),
          });
          const data = await readJson(response);
          if (!data.ok) throw new Error(data.error || '重试失败');
          setTutor({
            ...tutor,
            busy: false,
            question: data.question ?? '',
            answer: '',
            reply: '',
            critique: '',
            awaitingNext: false,
            hints: [],
            hintBusy: false,
            layer: Math.max(1, data.layer ?? tutor.layer),
            turns: (tutor.turns ?? []).slice(0, Math.max(0, (tutor.turns ?? []).length - 1)),
            error: '',
          });
        } catch (error) {
          setTutor({ ...tutor, busy: false, error: String(error?.message ?? error) });
        }
      };

      const finalScore = async () => {
        if (!tutor) return;
        setTutor({ ...tutor, busy: true, error: '' });
        try {
          const response = await fetch('/dsh-brain/tutor', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              path: memory?.path,
              pointId: tutor.topicId,
              final: true,
              turns: tutor.turns ?? [],
            }),
          });
          const data = await readJson(response);
          if (!data.ok) throw new Error(data.error || '评分失败');
          if (data.points) setMemory(data);
          window.dispatchEvent(new Event('dsh-brain-scored'));
          setTutor({
            ...tutor,
            busy: false,
            question: '',
            answer: '',
            reply: data.reply ?? '',
            reference: data.reference ?? '',
            critique: '',
            awaitingNext: false,
            hints: [],
            score: data.score ?? null,
            layer: 3,
            error: '',
          });
        } catch (error) {
          setTutor({ ...tutor, busy: false, error: String(error?.message ?? error) });
        }
      };

      const nextLayer = async () => {
        if (!tutor) return;
        setTutor({ ...tutor, busy: true, error: '' });
        try {
          const response = await fetch('/dsh-brain/tutor', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: memory?.path, pointId: tutor.topicId, next: true, turns: tutor.turns ?? [], question: tutor.question }),
          });
          const data = await readJson(response);
          if (!data.ok) throw new Error(data.error || '出题失败');
          setTutor({
            ...tutor,
            busy: false,
            question: data.question ?? '',
            answer: '',
            critique: '',
            awaitingNext: false,
            hints: [],
            hintBusy: false,
            layer: Math.min(3, Math.max(1, data.layer ?? ((tutor.layer ?? 1) + 1))),
            error: '',
          });
        } catch (error) {
          setTutor({ ...tutor, busy: false, error: String(error?.message ?? error) });
        }
      };

      const askHint = async () => {
        if (!tutor || tutor.busy || tutor.hintBusy) return;
        const level = (tutor.hints?.length ?? 0) + 1;
        setTutor({ ...tutor, hintBusy: true });
        try {
          const response = await fetch('/dsh-brain/tutor', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: memory?.path, pointId: tutor.topicId, hint: true, hintLevel: level }),
          });
          const data = await readJson(response);
          if (!data.ok) throw new Error(data.error || '提示失败');
          if (typeof data.hint !== 'string' || !data.hint.trim()) {
            throw new Error('服务端没有返回提示（Host 是否已重启？）');
          }
          setTutor({ ...tutor, hintBusy: false, hints: [...(tutor.hints ?? []), data.hint.trim()] });
        } catch (error) {
          setTutor({ ...tutor, hintBusy: false, error: String(error.message || error) });
        }
      };

      const recRef = useRef(null);
      const chunksRef = useRef([]);
      const [recording, setRecording] = useState(false);
      const [asrBusy, setAsrBusy] = useState(false);

      const startRec = async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
          chunksRef.current = [];
          recorder.ondataavailable = (event) => { if (event.data && event.data.size) chunksRef.current.push(event.data); };
          recorder.onstop = async () => {
            stream.getTracks().forEach((track) => track.stop());
            const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
            if (!blob.size) return;
            setAsrBusy(true);
            try {
              const response = await fetch('/dsh-brain/asr?format=webm', {
                method: 'POST',
                headers: { 'content-type': 'application/octet-stream' },
                body: blob,
              });
              const data = await readJson(response);
              if (!data.ok) throw new Error(data.error || '转写失败');
              setTutor((prev) => prev ? { ...prev, answer: (prev.answer ? prev.answer + ' ' : '') + (data.text ?? '') } : prev);
            } catch (error) {
              setTutor((prev) => prev ? { ...prev, error: String(error?.message ?? error) } : prev);
            } finally {
              setAsrBusy(false);
            }
          };
          recorder.start();
          recRef.current = recorder;
          setRecording(true);
        } catch (error) {
          setTutor((prev) => prev ? { ...prev, error: '麦克风不可用：' + String(error?.message ?? error) } : prev);
        }
      };

      const stopRec = () => {
        try {
          recRef.current?.stop();
        } catch {
          /* 忽略 */
        }
        recRef.current = null;
        setRecording(false);
      };

      const answerTutor = async () => {
        if (!tutor || !tutor.answer.trim()) return;
        setTutor({ ...tutor, busy: true, error: '' });
        try {
          const response = await fetch('/dsh-brain/tutor', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              path: memory?.path,
              pointId: tutor.topicId,
              answer: tutor.answer,
              question: tutor.question,
              turns: tutor.turns ?? [],
            }),
          });
          const data = await readJson(response);
          if (!data.ok) throw new Error(data.error || '评分失败');
          if (data.done) {
            if (data.points) setMemory(data);
            const finalTurns = [...(tutor.turns ?? []), { q: tutor.question, a: tutor.answer.trim() }];
            window.dispatchEvent(new Event('dsh-brain-scored'));
            setTutor({ ...tutor, busy: false, question: '', answer: '', reply: data.reply ?? '', reference: data.reference ?? '', hints: [], turns: finalTurns, score: data.score ?? null, layer: 3, error: '' });
          } else if (data.awaitingNext) {
            setTutor({
              ...tutor,
              busy: false,
              question: '',
              answer: '',
              critique: data.critique ?? '',
              awaitingNext: true,
              hints: [],
              hintBusy: false,
              layer: Math.max(1, data.layer ?? tutor.layer),
              turns: [...(tutor.turns ?? []), { q: tutor.question, a: tutor.answer.trim() }],
              error: '',
            });
          } else {
            setTutor({ ...tutor, busy: false, question: data.question ?? '', answer: '', critique: '', awaitingNext: false, hints: [], hintBusy: false, layer: data.layer ?? (tutor.layer + 1), error: '' });
          }
        } catch (error) {
          setTutor({ ...tutor, busy: false, error: String(error.message || error) });
        }
      };

      const copyPrompt = async (item, title) => {
        const prompt = [
          `请用费曼学习法考我《${title}》里的这一部分：${item.title}`,
          '',
          '规则：',
          '1. 先只问一个问题，不要给答案；',
          '2. 我用大白话讲完后，你指出我讲漏、讲错、或只是背下来的地方；',
          '3. 然后按百分制给我打分，并说明扣分点；',
          '4. 打分后把分数写进第二大脑（调用强化记忆打分接口）。',
        ].join('\n');
        try {
          await navigator.clipboard.writeText(prompt);
          setToast('提示词已复制，粘贴到下方对话即可开始');
        } catch {
          setToast('复制失败，请手动点选文字');
        }
        setTimeout(() => setToast(''), 2600);
      };

      const hop = (path, title) => {
        if (!path || path === focus?.path) return;
        if (focus) setTrail((prev) => [...prev, focus]);
        goTo(path, title);
      };

      const back = () => {
        if (showAll) {
          setShowAll(false);
          return;
        }
        // 只回到「第二大脑最近的想法」，不回到上一层联想。
        setFocus(null);
        setNeighbors([]);
        setNote(null);
        setMessage('');
        setTrail([]);
        setBatch((n) => n + 1);
      };


      const search = async (event) => {
        if (event) event.preventDefault();
        const q = query.trim();
        if (!q) return;
        setBusy(true);
        setMessage('正在联想…（服务冷启动时约需 25 秒）');
        setHits([]);
        try {
          const response = await fetch('/dsh-brain/find?q=' + encodeURIComponent(q), { cache: 'no-store' });
          const result = await response.json().catch(() => null);
          const list = Array.isArray(result?.hits) ? result.hits : [];
          setHits(list);
          if (!list.length) {
            setMessage('没有找到相关记忆');
            return;
          }
          await goTo(list[0].path, list[0].title);
          setMessage('命中 ' + list.length + ' 条 · 已打开《' + String(list[0].title ?? '').slice(0, 24) + '》');
        } catch (error) {
          setMessage('联想失败：' + String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };

      if (!open) return null;

      const buildFolders = () => {
        const groups = new Map();
        for (const item of catalog) {
          const rel = String(item.rel ?? '');
          const parts = rel.split(/[\\/]+/).filter(Boolean);
          const folder = parts.length > 1 ? parts[0] : '（根目录）';
          if (!groups.has(folder)) groups.set(folder, []);
          groups.get(folder).push({
            path: item.path,
            rel,
            title: parts[parts.length - 1].replace(/\.md$/i, ''),
            at: 0,
          });
        }
        return [...groups.entries()]
          .map(([name, items]) => ({ name, items: items.sort((a, b) => a.title.localeCompare(b.title, 'zh')) }))
          .sort((a, b) => b.items.length - a.items.length);
      };

      const buildHistoryNodes = () => {
        const seen = new Set();
        const out = [];
        let counter = 0;
        for (const batch of history) {
          const fresh = (batch.hits ?? []).filter((hit) => {
            const key = hit.rel || hit.path;
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          if (!fresh.length) continue;
          const when = batch.at ? new Date(batch.at) : null;
          const stamp = when
            ? `${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')} ${when.toTimeString().slice(0, 5)}`
            : '';
          out.push(h('div', {
            key: `batch-${batch.at ?? out.length}`,
            style: {
              flexShrink: 0,
              padding: '10px 14px 6px',
              fontSize: '11px',
              color: 'rgba(226,232,240,.75)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            },
          }, stamp));
          for (const hit of fresh) {
            out.push(renderRow(hit, counter, 'hit'));
            counter += 1;
          }
        }
        return out;
      };

      const rowBase = {
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: '14px',
        padding: '11px 14px',
        borderRadius: '10px',
        cursor: 'pointer',
        border: '1px solid transparent',
        transition: 'background-color 160ms ease, border-color 160ms ease, transform 160ms ease',
      };

      const deleteMemory = async (item) => {
        if (!item?.path) return;
        try {
          const response = await fetch('/dsh-brain/forget', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: item.path }),
          });
          const payload = await response.json().catch(() => null);
          if (payload?.cancelled) return;
          if (!response.ok || !payload?.ok) throw new Error(payload?.error || '删除失败');
          setCatalog((prev) => (prev ?? []).filter((row) => row.path !== item.path));
          setSelected((prev) => (prev && prev.path === item.path ? null : prev));
          setNote((prev) => (prev && prev.path === item.path ? null : prev));
        } catch (error) {
          setMessage(String(error?.message ?? '删除失败'));
        }
      };

      const renderRow = (item, index, kind, picker) => {
        const active = hover === item.path;
        const light = showAll;
        const isPicked = Boolean(selected && selected.path === item.path);
        const score = kind === 'recent' ? null : item.score;
        return h('div', {
          key: `${batch}-${item.path}`,
          style: {
            ...rowBase,
            background: active || isPicked
              ? (light ? 'rgba(56,189,248,.16)' : 'rgba(56,189,248,.09)')
              : (light ? 'transparent' : 'rgba(255,255,255,.02)'),
            borderColor: active
              ? (light ? 'rgba(15,23,42,.14)' : 'rgba(56,189,248,.35)')
              : (light ? 'transparent' : 'rgba(255,255,255,.04)'),
            transform: active ? 'translateX(3px)' : 'none',
            animation: 'dshBrainRow 420ms cubic-bezier(.22,.8,.2,1) both',
            animationDelay: `${Math.min(index * 40, 120)}ms`,
          },
          onMouseEnter: () => setHover(item.path),
          onMouseLeave: () => setHover(null),
          onClick: () => (picker || hop)(item.path || item.rel, item.title),
        }, [
          h('span', {
            key: 'rank',
            style: {
              width: '18px',
              textAlign: 'right',
              fontSize: '11px',
              color: light ? '#475569' : 'rgba(203,213,225,.72)',
              fontVariantNumeric: 'tabular-nums',
            },
          }, String(index + 1)),
          h('div', {
            key: 'body',
            style: { flex: '1 1 auto', minWidth: '0', display: 'flex', flexDirection: 'column', gap: '6px' },
          }, [
            h('div', {
              key: 'title',
              style: {
                fontSize: '13px',
                color: light ? (active ? '#0f172a' : '#1e293b') : (active ? '#ffffff' : 'rgba(248,250,252,.94)'),
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            }, item.title),
            item.memory && item.memory.total
              ? h('div', {
                key: 'mem',
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '10.5px',
                  fontVariantNumeric: 'tabular-nums',
                  color: light ? '#475569' : 'rgba(203,213,225,.7)',
                },
              }, [
                h('span', {
                  key: 'p',
                  style: {
                    padding: '1px 6px',
                    borderRadius: '999px',
                    background: item.memory.done
                      ? 'rgba(250,204,21,.18)'
                      : (light ? 'rgba(15,23,42,.05)' : 'rgba(148,163,184,.12)'),
                    color: item.memory.done
                      ? (light ? '#92400e' : '#facc15')
                      : (light ? '#64748b' : 'rgba(203,213,225,.6)'),
                  },
                }, `强化 ${item.memory.done}/${item.memory.total}`),
                item.memory.done
                  ? h('span', {
                    key: 's',
                    style: { color: light ? '#b45309' : '#facc15', fontWeight: 600 },
                  }, `${item.memory.avg} 分`)
                  : null,
              ])
              : null,
            score === null ? null : h('div', {
              key: 'bar',
              style: {
                height: '2px',
                borderRadius: '2px',
                background: 'rgba(148,163,184,.12)',
                overflow: 'hidden',
              },
            }, h('div', {
              style: {
                width: `${Math.max(2, Math.round(score * 100))}%`,
                height: '100%',
                borderRadius: '2px',
                background: 'linear-gradient(90deg, rgba(56,189,248,.35), rgba(56,189,248,.95))',
                transition: 'width 520ms cubic-bezier(.22,.8,.2,1)',
              },
            })),
          ]),
          kind === 'hit' && item.at ? h('span', {
            key: 'time',
            style: {
              fontSize: '11px',
              color: 'rgba(203,213,225,.55)',
              fontVariantNumeric: 'tabular-nums',
              marginLeft: '2px',
            },
          }, new Date(item.at).toTimeString().slice(0, 5)) : null,
          score === null ? null : h('span', {
            key: 'score',
            style: {
              fontSize: '12px',
              color: 'rgba(125,211,252,.85)',
              fontVariantNumeric: 'tabular-nums',
              width: '44px',
              textAlign: 'right',
            },
          }, score.toFixed(3)),
        ]);
      };

      // 把模型的评语拆成分点 + 总结，排版成整齐的条目
      const renderFeedback = (text) => {
        const rawText = String(text || '').trim();
        if (!rawText) return null;
        const summaryMatch = rawText.match(/一句话[：:]\s*([\s\S]*)$/);
        const summary = summaryMatch ? summaryMatch[1].trim() : '';
        const body = summaryMatch ? rawText.slice(0, summaryMatch.index).trim() : rawText;
        const pieces = body
          .split(/(?:^|\n)\s*\d+\s*[.、)）]\s*/)
          .map((row) => row.trim())
          .filter(Boolean);
        const points = pieces.length ? pieces : (body ? [body] : []);
        return h('div', {
          key: 'feedback',
          style: { display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '4px' },
        }, [
          ...points.map((point, index) => h('div', {
            key: `fb-${index}`,
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              gap: '10px',
              padding: '10px 12px',
              borderRadius: '9px',
              background: 'rgba(15,23,42,.03)',
            },
          }, [
            h('span', {
              key: 'n',
              style: {
                flex: '0 0 auto',
                width: '18px',
                height: '18px',
                borderRadius: '999px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '10.5px',
                fontWeight: 700,
                color: '#0369a1',
                background: 'rgba(2,132,199,.12)',
                marginTop: '1px',
              },
            }, String(index + 1)),
            h('span', {
              key: 't',
              style: { flex: '1 1 auto', fontSize: '13px', lineHeight: 1.9, color: '#1e293b' },
            }, point),
          ])),
          summary
            ? h('div', {
              key: 'sum',
              style: {
                display: 'flex',
                gap: '10px',
                padding: '11px 13px',
                borderRadius: '9px',
                background: 'rgba(2,132,199,.07)',
                borderLeft: '3px solid rgba(2,132,199,.55)',
              },
            }, [
              h('span', {
                key: 'l',
                style: { flex: '0 0 auto', fontSize: '11px', fontWeight: 700, color: '#0369a1', marginTop: '2px' },
              }, '一句话'),
              h('span', {
                key: 't',
                style: { flex: '1 1 auto', fontSize: '13px', lineHeight: 1.9, color: '#0c4a6e' },
              }, summary),
            ])
            : null,
        ]);
      };

      const historyNodes = buildHistoryNodes();

      return h('div', {
        onClick: (event) => {
          // 点空白处（含输入框上方的区域）也能退出，和 Esc 一致。
          if (event.target === event.currentTarget) close();
        },
        style: {
          position: 'fixed',
          inset: '0',
          zIndex: 2147482500,
          background: visible ? 'rgba(0, 0, 0, 0.58)' : 'rgba(0, 0, 0, 0)',
          backdropFilter: visible ? 'blur(14px)' : 'blur(0px)',
          WebkitBackdropFilter: visible ? 'blur(14px)' : 'blur(0px)',
          transition: 'background-color 520ms ease, backdrop-filter 520ms ease, -webkit-backdrop-filter 520ms ease',
          color: 'var(--dsw-alias-label-primary)',
          fontFamily: 'inherit',
          display: 'flex',
          flexDirection: 'column',
        },
      }, [
        h('style', { key: 'kf' }, SPACE_KEYFRAMES + SPACE_INPUT_CSS),
        h('div', {
          key: 'paper-full',
          'aria-hidden': true,
          style: {
            position: 'absolute',
            inset: '0',
            zIndex: 0,
            background: 'linear-gradient(180deg, rgba(255,255,255,.985) 0%, rgba(238,243,250,.97) 100%)',
            opacity: showAll ? 1 : 0,
            transition: 'opacity 520ms ease',
            pointerEvents: 'none',
          },
        }),
        h('div', {
          key: 'top',
          style: {
            opacity: visible ? 1 : 0,
            transition: 'opacity 320ms ease',
            transitionDelay: visible ? '560ms' : '0ms',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            position: 'relative',
            zIndex: 1,
            padding: '18px 26px 8px',
          },
        }, [
          h('div', {
            key: 'brand',
            style: { fontSize: '12px', letterSpacing: '.14em', color: showAll ? '#0369a1' : 'rgba(147,197,253,.9)' },
          }, '第二大脑'),
          h('div', { key: 'spacer', style: { flex: '1 1 auto' } }),
          h('div', {
            key: 'steps',
            style: { fontSize: '11px', color: showAll ? '#334155' : 'rgba(203,213,225,.8)' },
          }, trail.length ? `已走 ${trail.length} 步` : ''),
          h('button', {
            key: 'close',
            type: 'button',
            onClick: close,
            style: {
              cursor: 'pointer',
              background: 'transparent',
              border: showAll ? '1px solid rgba(15,23,42,.18)' : '1px solid rgba(125,211,252,.2)',
              color: showAll ? '#334155' : 'rgba(226,232,240,.75)',
              borderRadius: '8px',
              padding: '5px 12px',
              font: 'inherit',
              fontSize: '12px',
            },
          }, '关闭'),
        ]),
        h('form', {
          key: 'search',
          onSubmit: search,
          style: {
            position: 'relative',
            zIndex: 1,
            alignSelf: 'center',
            marginTop: showAll ? '0.35cm' : '1.5cm',
            marginBottom: '16px',
            width: 'min(560px, 56vw)',
            opacity: visible ? 1 : 0,
            transform: visible ? 'translateY(0)' : 'translateY(-18px)',
            transition: 'opacity 320ms ease, transform 460ms cubic-bezier(.2,.85,.2,1)',
            transitionDelay: visible ? '900ms' : '0ms',
          },
        }, h('div', { key: 'stack', style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
          h('input', {
            key: 'input',
            value: query,
            onChange: (event) => setQuery(event.target.value),
            placeholder: '输入一个想法，开始联想',
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                search(event);
              }
            },
            className: showAll ? 'dsh-brain-input on-paper' : 'dsh-brain-input',
            style: {
              display: showAll ? 'none' : 'block',
              width: '100%',
              boxSizing: 'border-box',
              padding: '7px 12px',
              borderRadius: '9px',
              border: showAll ? '1px solid rgba(15,23,42,.18)' : '1px solid rgba(125,211,252,.18)',
              background: showAll ? 'rgba(255,255,255,.92)' : 'rgba(11,15,24,.6)',
              color: showAll ? '#0f172a' : '#f8fafc',
              caretColor: showAll ? '#0f172a' : '#f8fafc',
              font: 'inherit',
              fontSize: '12.5px',
              outline: 'none',
            },
          }),
          h('div', {
            key: 'esc',
            style: {
              textAlign: 'center',
              fontSize: '13px',
              fontWeight: 600,
              color: showAll ? '#334155' : 'rgba(203,213,225,.92)',
              letterSpacing: '.04em',
            },
          }, '按 Esc 返回会话'),
        ])),
        h('div', {
          key: 'body',
          style: {
            opacity: visible ? 1 : 0,
            transition: 'opacity 320ms ease',
            transitionDelay: visible ? '560ms' : '0ms',
            flex: '1 1 auto',
            display: 'flex',
            minHeight: '0',
            position: 'relative',
            zIndex: 1,
            paddingTop: '6px',
            paddingRight: '26px',
            paddingBottom: '18px',
            paddingLeft: '26px',
            gap: '20px',
          },
        }, [
          h('div', {
            key: 'list',
            style: {
              flex: '1 1 auto',
              minWidth: '0',
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
              minHeight: '0',
              position: 'relative',
            },
          }, [
            showAll ? (
                    h('div', {
                      key: 'head-all-fixed',
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flex: '0 0 auto',
                        margin: '0 0 8px',
                        padding: '2px 2px 10px',
                        borderBottom: '1px solid rgba(15,23,42,.08)',
                        animation: 'dshBrainFade 320ms ease',
                      },
                    }, [
                      h('span', { key: 't', style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '全部记忆'),
                      h('div', { key: 'right', style: { display: 'flex', alignItems: 'center', gap: '10px' } }, [
                      h('span', { key: 'c', style: { fontSize: '11px', color: '#334155' } }, `${catalog.length} 篇`),
                      h('span', {
                        key: 'back-assoc',
                        onClick: () => {
                        setShowAll(false);
                        if (selected) {
                          setTrail([]);
                          goTo(selected.path, selected.title);
                        }
                      },
                        onMouseEnter: () => setHover('__assoc__'),
                        onMouseLeave: () => setHover(null),
                        style: {
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          cursor: 'pointer',
                          fontSize: '12px',
                          fontWeight: 500,
                          color: '#ffffff',
                          padding: '5px 13px',
                          borderRadius: '999px',
                          border: '1px solid transparent',
                          background: hover === '__assoc__' ? '#0369a1' : '#0284c7',
                          boxShadow: hover === '__assoc__' ? '0 2px 8px rgba(2,132,199,.35)' : '0 1px 3px rgba(2,132,199,.25)',
                          transition: 'background-color 160ms ease, box-shadow 160ms ease',
                        },
                      }, ['返回联想场', h('span', { key: 'arrow', style: { fontSize: '12px' } }, '←')]),
                    ])
                    ])
            ) : null,
            h('div', {
              key: 'scroll',
              ref: scrollRef,
              style: {
                flex: '1 1 auto',
                minHeight: '0',
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                position: 'relative',
                opacity: viewVisible ? 1 : 0,
                transition: 'opacity 320ms ease',
                paddingTop: showAll ? '14px' : '10px',
                paddingRight: '6px',
                paddingLeft: showAll ? '8px' : '0',
                transition: 'padding 320ms ease, padding-left 320ms ease',
              },
            }, [

            focus ? h('div', {
              key: 'head',
              style: {
                display: 'flex',
                alignItems: 'baseline',
                gap: '10px',
                padding: '2px 14px 10px',
                animation: 'dshBrainFade 320ms ease',
              },
            }, [
              h('span', {
                key: 'label',
                style: { fontSize: '11px', color: showAll ? '#334155' : 'rgba(203,213,225,.8)' },
              }, '与'),
              h('span', {
                key: 'name',
                style: { fontSize: '14px', fontWeight: 600, color: showAll ? '#0f172a' : '#E2E8F0' },
              }, focus.title),
              h('span', {
                key: 'label2',
                style: { fontSize: '11px', color: showAll ? '#334155' : 'rgba(203,213,225,.8)' },
              }, '相似联想'),
            ]) : null,
            focus
              ? neighbors.map((item, index) => renderRow(item, index, 'near'))
              : showAll
                ? [
                  ...buildFolders().flatMap((folder) => {
                    const expanded = Boolean(folders[folder.name]);
                    const head = h('div', {
                      key: `f-${folder.name}`,
                      onClick: () => setFolders((prev) => ({ ...prev, [folder.name]: !expanded })),
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        flexShrink: 0,
                        padding: '9px 14px',
                        borderRadius: '8px',
                        cursor: 'pointer',
                        fontSize: '13px',
                        color: expanded ? '#0c4a6e' : '#1e293b',
                        background: expanded ? 'rgba(56,189,248,.16)' : 'transparent',
                        transition: 'background-color 150ms ease',
                      },
                    }, [
                      h('span', {
                        key: 'chev',
                        style: {
                          width: '12px',
                          fontSize: '10px',
                          color: 'rgba(2,132,199,.85)',
                          transform: expanded ? 'rotate(90deg)' : 'none',
                          transition: 'transform 180ms ease',
                          display: 'inline-block',
                        },
                      }, '▶'),
                      h('span', { key: 'name', style: { flex: '1 1 auto' } }, folder.name),
                      h('span', { key: 'n', style: { fontSize: '11px', color: '#475569' } }, String(folder.items.length)),
                    ]);
                    if (!expanded) return [head];
                    return [
                      head,
                      h('div', {
                        key: `${folder.name}-list`,
                        style: { marginLeft: '22px', display: 'flex', flexDirection: 'column', gap: '2px' },
                      }, folder.items.map((item, index) => renderRow(item, index, 'recent', openNote))),
                    ];
                  }),
                ]
                : [
                  h('div', {
                    key: 'head-hits',
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '2px 14px 10px',
                      animation: 'dshBrainFade 320ms ease',
                    },
                  }, [
                    h('span', {
                      key: 't',
                      style: { fontSize: '12px', color: 'rgba(203,213,225,.8)' },
                    }, '第二大脑最近的想法'),
                    h('span', {
                      key: 'all-link',
                      onClick: () => setShowAll(true),
                      onMouseEnter: () => setHover('__all__'),
                      onMouseLeave: () => setHover(null),
                      style: {
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        cursor: 'pointer',
                        fontSize: '12.5px',
                        fontWeight: 500,
                        color: hover === '__all__' ? '#0f172a' : '#334155',
                        padding: '5px 12px',
                        borderRadius: '10px',
                        border: `1px solid ${hover === '__all__' ? 'rgba(15,23,42,.22)' : 'rgba(15,23,42,.12)'}`,
                        background: hover === '__all__' ? 'rgba(255,255,255,.99)' : 'rgba(255,255,255,.92)',
                        boxShadow: '0 1px 2px rgba(15,23,42,.08)',
                        transition: 'background-color 160ms ease, border-color 160ms ease, color 160ms ease',
                      },
                    }, ['查看全部记忆', h('span', { key: 'arrow', style: { fontSize: '12.5px' } }, '→')]),
                  ]),
                  historyNodes.length
                    ? null
                    : h('div', {
                      key: 'empty-hits',
                      style: {
                        padding: '0 14px 10px',
                        fontSize: '11.5px',
                        color: 'rgba(203,213,225,.6)',
                      },
                    }, '还没有联想记录。说点什么，或点右上角「全部记忆」。'),
                  ...historyNodes,
                ],
            message ? h('div', {
              key: 'msg',
              style: {
                padding: '10px 14px',
                fontSize: '11.5px',
                color: 'rgba(203,213,225,.85)',
              },
            }, busy ? '…' : message) : null,
            ]),
            h('div', {
              key: 'trail',
              style: {
                flex: '0 0 auto',
                display: 'flex',
                gap: '6px',
                flexWrap: 'wrap',
                padding: '10px 14px 2px',
                marginTop: '4px',
                borderTop: '1px solid rgba(125,211,252,.10)',
                animation: 'dshBrainFade 260ms ease',
              },
            }, [
              showAll ? h('span', {
                key: 'root',
                onClick: () => {
                  // 先退出正在看的笔记，再收起文件夹、回到顶部。
                  setFocus(null);
                  setNeighbors([]);
                  setNote(null);
                  setMessage('');
                  setTrail([]);
                  setSelected(null);
                  setFolders({});
                  if (scrollRef.current) scrollRef.current.scrollTop = 0;
                },
                onMouseEnter: () => setHover('__root__'),
                onMouseLeave: () => setHover(null),
                style: {
                  cursor: 'pointer',
                  fontSize: '11.5px',
                  color: hover === '__root__' ? '#0f172a' : '#334155',
                  border: '1px solid rgba(15,23,42,.18)',
                  background: hover === '__root__' ? 'rgba(15,23,42,.05)' : 'transparent',
                  borderRadius: '999px',
                  padding: '3px 11px',
                  transition: 'background-color 160ms ease, color 160ms ease',
                },
              }, '根目录') : h('span', {
                key: 'back',
                onClick: () => {
                  if (trail.length || focus || showAll) back();
                },
                style: {
                  cursor: trail.length || focus || showAll ? 'pointer' : 'default',
                  fontSize: '11px',
                  color: trail.length || focus || showAll ? 'rgba(125,211,252,.95)' : 'rgba(203,213,225,.35)',
                  border: `1px solid ${trail.length || focus || showAll ? 'rgba(125,211,252,.3)' : 'rgba(203,213,225,.15)'}`,
                  borderRadius: '999px',
                  padding: '2px 9px',
                },
              }, '最近想法'),

            ]),
          ]),
          h('div', {
            key: 'reader',
            style: {
              width: '42%',
              minWidth: '300px',
              maxWidth: '600px',
              display: 'flex',
              flexDirection: 'column',
              minHeight: '0',
              borderLeft: '1px solid rgba(125,211,252,.12)',
              paddingLeft: '20px',
            },
          }, note ? h('div', {
            key: `${batch}-${note.path}`,
            style: {
              flex: '1 1 auto',
              minHeight: '0',
              display: 'flex',
              flexDirection: 'column',
              animation: 'dshBrainRise 300ms ease',
            },
          }, [
            h('div', {
              key: 'titlebar',
              style: {
                flex: '0 0 auto',
                display: 'flex',
                alignItems: 'flex-start',
                gap: '10px',
                padding: '2px 0 10px',
                marginBottom: '2px',
                borderBottom: showAll ? '1px solid rgba(15,23,42,.10)' : '1px solid rgba(125,211,252,.16)',
              },
            }, [
              h('div', {
                key: 'title',
                style: {
                  flex: '1 1 auto',
                  fontSize: '14px',
                  fontWeight: 600,
                  lineHeight: '1.5',
                  color: showAll ? '#0f172a' : '#f1f5f9',
                },
              }, note.title),
              h('span', {
                key: 'memory',
                onClick: () => openMemory(note.path),
                onMouseEnter: () => setHover('__memory__'),
                onMouseLeave: () => setHover(null),
                style: {
                  flex: '0 0 auto',
                  cursor: 'pointer',
                  fontSize: '11.5px',
                  fontWeight: 500,
                  padding: '4px 10px',
                  borderRadius: '999px',
                  color: showAll ? '#ffffff' : '#e0f2fe',
                  background: showAll ? '#0284c7' : 'rgba(56,189,248,.20)',
                  border: showAll ? '1px solid transparent' : '1px solid rgba(125,211,252,.45)',
                  transition: 'background-color 160ms ease',
                },
              }, '强化记忆'),
            ]),
            h('div', {
              key: 'scroll',
              style: { flex: '1 1 auto', minHeight: '0', overflowY: 'auto', paddingRight: '6px' },
            }, [
              h('div', {
                key: 'meta',
                style: {
                  fontSize: '11px',
                  color: showAll ? '#475569' : 'rgba(203,213,225,.82)',
                  margin: '4px 0 14px',
                },
              }, `${note.rel ?? ''}${note.updated ? ` · ${spaceTime(note.updated)}` : ''}`),
              ...String(note.text ?? '')
                .replace(/^---[\s\S]*?\n---\n/, '')
                .split(/\n{2,}/)
                .map((paragraph) => paragraph.trim())
                .filter((paragraph) => paragraph.length > 0)
                .map((paragraph, index) => h('p', {
                  key: `p-${index}`,
                  'data-brain-note': String(note.title ?? ''),
                  style: {
                    margin: '0 0 12px',
                    fontSize: '13px',
                    lineHeight: '1.75',
                    color: showAll ? '#1e293b' : 'rgba(226,232,240,.9)',
                    whiteSpace: 'pre-wrap',
                  },
                }, paragraph.replace(/^#{1,6}\s*/, ''))),
            ]),
            showAll ? h('div', {
              key: 'delete-bar',
              style: { flex: '0 0 auto', display: 'flex', justifyContent: 'flex-end', paddingTop: '10px' },
            }, [
              h('span', {
                title: '删除这篇记忆',
                onClick: (event) => { event.stopPropagation(); deleteMemory(note); },
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '30px',
                  height: '30px',
                  borderRadius: '8px',
                  color: '#dc2626',
                  cursor: 'pointer',
                  background: 'rgba(220,38,38,.06)',
                  border: '1px solid rgba(220,38,38,.25)',
                },
              }, h('svg', {
                width: 16,
                height: 16,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 2,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
              }, [
                h('path', { key: 'p1', d: 'M3 6h18' }),
                h('path', { key: 'p2', d: 'M8 6V4h8v2' }),
                h('path', { key: 'p3', d: 'M19 6l-1 14H6L5 6' }),
                h('path', { key: 'p4', d: 'M10 11v6M14 11v6' }),
              ])),
            ]) : null,
          ]) : h('div', {
            key: 'placeholder',
            style: { fontSize: '12.5px', color: 'rgba(203,213,225,.8)', lineHeight: '1.8' },
          }, focus ? '正在读取…' : '选一条记忆，它的原文会出现在这里。')),
        ]),
        memoryOpen
          ? h('div', {
            key: 'memory-panel',
            style: {
              position: 'fixed',
              inset: '0',
              zIndex: 2147482600,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: arena && tutor
                ? 'radial-gradient(circle at 32% 18%, rgba(224,242,254,.94), rgba(186,230,253,.90) 42%, rgba(147,197,253,.86) 100%)'
                : 'radial-gradient(circle at 32% 18%, rgba(240,249,255,.95), rgba(219,234,254,.92) 55%, rgba(191,219,254,.90) 100%)',
              backdropFilter: 'blur(10px) saturate(120%)',
              WebkitBackdropFilter: 'blur(10px) saturate(120%)',
              transition: 'background 780ms ease-in-out',
              animation: 'dshBrainFade 260ms ease both',
            },
            onClick: (event) => { if (event.target === event.currentTarget) setMemoryOpen(false); },
          }, h('div', {
            key: 'card',
            style: {
              width: 'min(760px, 92vw)',
              maxHeight: '86vh',
              display: 'flex',
              flexDirection: 'column',
              background: '#ffffff',
              color: '#0f172a',
              borderRadius: '14px',
              boxShadow: '0 24px 64px rgba(2,6,23,.38)',
              overflow: 'hidden',
              animation: 'dshBrainArena 320ms cubic-bezier(.2,.8,.2,1) both',
            },
          }, [
            h('div', {
              key: 'head',
              style: {
                flex: '0 0 auto',
                display: 'flex',
                alignItems: 'baseline',
                gap: '10px',
                padding: '14px 18px 12px',
                borderBottom: '1px solid rgba(15,23,42,.08)',
              },
            }, [
              h('span', { key: 't', style: { fontSize: '14px', fontWeight: 600 } }, '强化记忆'),
              h('span', {
                key: 'n',
                style: { fontSize: '12px', color: '#64748b' },
              }, memory ? `${memory.done}/${memory.total} 条已强化 · ${memory.percent}% · 平均 ${memory.average} 分` : '载入中…'),
              h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
              h('span', {
                key: 'x',
                onClick: () => setMemoryOpen(false),
                style: { cursor: 'pointer', fontSize: '12px', color: '#475569' },
              }, '关闭'),
            ]),
            h('div', {
              key: 'body',
              style: { flex: '1 1 auto', minHeight: '0', overflowY: 'auto', padding: '12px 18px 18px' },
            }, memory?.error
              ? h('div', { key: 'err', style: { fontSize: '12.5px', color: '#b91c1c', lineHeight: 1.8 } }, memory.error)
              : !memory
                ? h('div', { key: 'loading', style: { fontSize: '12.5px', color: '#64748b' } }, '正在读取…')
                : historyOpen
                  ? h('div', {
                    key: 'history',
                    style: { display: 'flex', flexDirection: 'column', gap: '8px' },
                  }, [
                    h('div', {
                      key: 'back-chapters',
                      onClick: () => {
                        setHistoryOpen(false);
                        setDoneList(null);
                      },
                      style: {
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        alignSelf: 'flex-start',
                        cursor: 'pointer',
                        fontSize: '12px',
                        color: '#0369a1',
                        padding: '4px 10px',
                        borderRadius: '999px',
                        background: 'rgba(2,132,199,.08)',
                      },
                    }, '← 返回章节'),
                    historyChapter
                      ? h('div', {
                        key: 'hint',
                        style: { fontSize: '11.5px', color: '#64748b', marginBottom: '2px' },
                      }, `记录 · ${historyChapter.slice(0, 30)}`)
                      : null,
                    (() => {
                      if (!doneList) {
                        return h('div', { key: 'loading', style: { fontSize: '12.5px', color: '#64748b' } }, '正在读取…');
                      }
                      if (doneList.error) {
                        return h('div', { key: 'err', style: { fontSize: '12.5px', color: '#b91c1c' } }, doneList.error);
                      }
                      const rows = (doneList.items ?? []).filter((item) => !historyChapter || item.chapter === historyChapter);
                      if (!rows.length) {
                        return h('div', { key: 'empty', style: { fontSize: '12.5px', color: '#64748b' } }, '这一章还没有完成过话题。');
                      }
                      return rows.map((item) => {
                        const expanded = historyExpanded === item.id;
                        const isQuiz = item.mode === 'quiz';
                        return h('div', {
                          key: item.id,
                          style: {
                            borderRadius: '10px',
                            border: '1px solid rgba(15,23,42,.10)',
                            background: expanded ? '#ffffff' : 'rgba(15,23,42,.02)',
                            overflow: 'hidden',
                          },
                        }, [
                          h('div', {
                            key: 'row',
                            onClick: () => setHistoryExpanded(expanded ? '' : item.id),
                            style: {
                              display: 'flex',
                              alignItems: 'baseline',
                              gap: '10px',
                              padding: '10px 12px',
                              cursor: 'pointer',
                            },
                          }, [
                            h('span', {
                              key: 's',
                              style: {
                                flex: '0 0 auto',
                                fontSize: '12px',
                                fontWeight: 700,
                                color: item.score >= 80 ? '#047857' : (item.score >= 60 ? '#b45309' : '#b91c1c'),
                                fontVariantNumeric: 'tabular-nums',
                              },
                            }, isQuiz ? `${item.correct ?? 0}/${item.total ?? 0} 题` : `${item.score} 分`),
                            h('span', {
                              key: 'tag',
                              style: {
                                flex: '0 0 auto',
                                fontSize: '10px',
                                padding: '1px 6px',
                                borderRadius: '999px',
                                border: '1px solid ' + (isQuiz ? 'rgba(180,83,9,.35)' : 'rgba(2,132,199,.35)'),
                                color: isQuiz ? '#b45309' : '#0369a1',
                                background: isQuiz ? 'rgba(180,83,9,.08)' : 'rgba(2,132,199,.08)',
                              },
                            }, isQuiz ? '选择题' : '问答'),
                            h('span', {
                              key: 't',
                              style: {
                                flex: '1 1 auto',
                                minWidth: '0',
                                fontSize: '12.5px',
                                color: '#1e293b',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              },
                            }, item.topic),
                            h('span', {
                              key: 'd',
                              style: { flex: '0 0 auto', fontSize: '11px', color: '#94a3b8' },
                            }, item.at ? new Date(item.at).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }).replace('/', '.') : ''),
                          ]),
                          expanded
                            ? h('div', {
                              key: 'body',
                              style: { padding: '0 12px 12px', display: 'flex', flexDirection: 'column', gap: '10px' },
                            }, [
                              h('div', { key: 'ch', style: { fontSize: '11.5px', color: '#64748b' } }, item.chapter),
                              isQuiz
                                ? h('div', { key: 'qnote', style: { fontSize: '11.5px', color: '#64748b' } },
                                  '共 ' + (item.total ?? 0) + ' 题，答对 ' + (item.correct ?? 0) + ' 题（' + item.score + ' 分）')
                                : h('div', {
                                  key: 'q',
                                  style: { fontSize: '13px', lineHeight: 1.85, color: '#0f172a' },
                                }, item.topic),
                              ...(isQuiz
                                ? (item.detail ?? []).map((row, index) => {
                                  const right = String(row.picked ?? '') === String(row.correct ?? '');
                                  return h('div', {
                                    key: 'qd-' + index,
                                    style: {
                                      padding: '8px 10px',
                                      borderRadius: '8px',
                                      background: right ? 'rgba(4,120,87,.06)' : 'rgba(185,28,28,.05)',
                                      border: '1px solid ' + (right ? 'rgba(4,120,87,.20)' : 'rgba(185,28,28,.20)'),
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: '3px',
                                    },
                                  }, [
                                    h('div', { key: 'q', style: { fontSize: '12px', lineHeight: 1.7, color: '#0f172a' } },
                                      (right ? '✓ ' : '✗ ') + (index + 1) + '. ' + row.q),
                                    h('div', { key: 'a', style: { fontSize: '11.5px', lineHeight: 1.7, color: '#047857' } }, '正确：' + row.correct),
                                    right ? null : h('div', { key: 'p', style: { fontSize: '11.5px', lineHeight: 1.7, color: '#b91c1c' } }, '你选：' + row.picked),
                                  ]);
                                })
                                : null),
                              ...(item.turns ?? []).map((turn, index) => h('div', {
                                key: `turn-${index}`,
                                style: {
                                  padding: '10px 12px',
                                  borderRadius: '9px',
                                  background: 'rgba(2,132,199,.05)',
                                },
                              }, [
                                h('div', { key: 'q', style: { fontSize: '12.5px', color: '#0c4a6e', lineHeight: 1.8 } }, `问：${turn.q}`),
                                h('div', { key: 'a', style: { fontSize: '12.5px', color: '#334155', lineHeight: 1.8, marginTop: '4px', whiteSpace: 'pre-wrap' } }, `答：${turn.a}`),
                              ])),
                              item.reference
                                ? h('div', {
                                  key: 'ref',
                                  style: {
                                    padding: '10px 12px',
                                    borderRadius: '9px',
                                    background: 'rgba(16,185,129,.08)',
                                    border: '1px solid rgba(16,185,129,.25)',
                                  },
                                }, [
                                  h('div', { key: 'l', style: { fontSize: '11px', fontWeight: 700, color: '#047857', marginBottom: '4px' } }, '参考要点'),
                                  h('div', { key: 't', style: { fontSize: '12.5px', lineHeight: 1.8, color: '#064e3b' } }, item.reference),
                                ])
                                : null,
                              item.comment ? renderFeedback(item.comment) : null,
                            ])
                            : null,
                        ]);
                      });
                    })(),
                  ])
                  : arena && !tutor && chooser
                  ? h('div', {
                    key: 'chooser',
                    style: {
                      padding: '16px 16px 14px',
                      borderRadius: '10px',
                      border: '1px solid rgba(15,23,42,.10)',
                      background: 'rgba(255,255,255,.72)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                    },
                  }, [
                    h('div', { key: 't', style: { fontSize: '13px', fontWeight: 600, color: '#0f172a' } },
                      (chooser.title ?? '').slice(0, 40) + ' · 选一种强化方式'),
                    h('div', { key: 'b', style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
                      chooser.active
                        ? h('button', {
                          key: 'resume',
                          onClick: () => {
                            const session = chooser.active;
                            setChooser(null);
                            resumeSession(session);
                          },
                          style: {
                            fontSize: '12.5px',
                            fontWeight: 600,
                            padding: '10px 14px',
                            borderRadius: '9px',
                            border: '1px solid rgba(2,132,199,.45)',
                            background: 'rgba(2,132,199,.12)',
                            color: '#0369a1',
                            cursor: 'pointer',
                          },
                        }, '继续问答（第 ' + Math.max(1, Math.min(3, chooser.active.layer ?? 1)) + ' 层）')
                        : null,
                      h('button', {
                        key: 'socratic',
                        onClick: () => {
                          const chapter = chooser;
                          setChooser(null);
                          startChapter(chapter);
                        },
                        style: {
                          flex: '1 1 0',
                          fontSize: '12.5px',
                          fontWeight: 600,
                          padding: '10px 14px',
                          borderRadius: '9px',
                          border: '1px solid rgba(2,132,199,.3)',
                          background: 'rgba(2,132,199,.08)',
                          color: '#0369a1',
                          cursor: 'pointer',
                        },
                      }, chooser.active ? '从头重新问答' : '三层追问（费曼）'),
                      h('button', {
                        key: 'quiz',
                        onClick: () => {
                          const chapter = chooser;
                          setChooser(null);
                          setArena(chapter.id);
                          startQuiz(chapter);
                        },
                        style: {
                          flex: '1 1 0',
                          fontSize: '12.5px',
                          fontWeight: 600,
                          padding: '10px 14px',
                          borderRadius: '9px',
                          border: '1px solid rgba(180,83,9,.3)',
                          background: 'rgba(180,83,9,.08)',
                          color: '#b45309',
                          cursor: 'pointer',
                        },
                      }, '选择题（4 题）'),
                    ]),
                    h('div', {
                      key: 'back',
                      onClick: () => { setChooser(null); setArena(null); },
                      style: { fontSize: '11.5px', color: '#94a3b8', cursor: 'pointer' },
                    }, '返回章节'),
                  ])
                  : arena && quiz
                  ? h('div', {
                    key: 'arena',
                    style: { display: 'flex', flexDirection: 'column', gap: '12px' },
                  }, [
                    h('div', {
                      key: 'meta',
                      style: { display: 'flex', alignItems: 'baseline', gap: '10px', fontSize: '11.5px', color: '#64748b' },
                    }, [
                      h('span', { key: 'c' }, ((memory.chapters ?? []).find((row) => row.id === arena)?.title ?? '').slice(0, 40)),
                      h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
                      h('span', {
                        key: 'back',
                        onClick: () => { setArena(null); setQuiz(null); },
                        style: { cursor: 'pointer', color: '#475569' },
                      }, '返回章节'),
                    ]),
                    renderQuiz(),
                  ])
                  : arena && tutor
                  ? h('div', {
                    key: 'arena',
                    style: { display: 'flex', flexDirection: 'column', gap: '12px' },
                  }, [
                    h('div', {
                      key: 'meta',
                      style: { display: 'flex', alignItems: 'baseline', gap: '10px', fontSize: '11.5px', color: '#64748b' },
                    }, [
                      h('span', { key: 'c' }, (memory.chapters.find((row) => row.id === arena)?.title ?? '').slice(0, 40)),
                      h('span', { key: 'l', style: { color: '#0284c7', fontWeight: 600 } }, `第 ${Math.max(1, Math.min(3, (tutor.turns?.length ?? 0) + (tutor.question ? 1 : 0) || 1))} / 3 层`),
                      h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
                      h('span', {
                        key: 'back',
                        onClick: () => { setArena(null); setTutor(null); },
                        style: { cursor: 'pointer', color: '#475569' },
                      }, '返回章节'),
                    ]),
                    tutor.error
                      ? h('div', { key: 'terr', style: { fontSize: '12px', color: '#b91c1c' } }, tutor.error)
                      : null,
                    tutor.busy && !tutor.question
                      ? h('div', {
                        key: 'spin',
                        style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', color: '#64748b' },
                      }, [
                        h('span', {
                          key: 'dot',
                          style: {
                            width: '9px',
                            height: '9px',
                            borderRadius: '9px',
                            background: '#0ea5e9',
                            animation: 'dshBrainPulse 900ms ease-in-out infinite',
                          },
                        }),
                        h('span', { key: 'txt' }, '正在出题…'),
                      ])
                      : null,
                    tutor.question
                      ? h('div', {
                        key: 'q',
                        style: {
                          fontSize: '14.5px',
                          lineHeight: 1.85,
                          color: '#0f172a',
                          animation: 'dshBrainCRT 420ms cubic-bezier(.2,.8,.2,1) both',
                          transformOrigin: 'top',
                        },
                      }, tutor.question)
                      : null,
                    (tutor.hints ?? []).length
                      ? h('div', {
                        key: 'hints',
                        style: { display: 'flex', flexDirection: 'column', gap: '4px' },
                      }, tutor.hints.map((hint, index) => h('div', {
                        key: `hint-${index}`,
                        style: {
                          fontSize: '12px',
                          lineHeight: 1.7,
                          color: '#075985',
                          background: 'rgba(2,132,199,.07)',
                          borderRadius: '8px',
                          padding: '6px 10px',
                        },
                      }, `提示 ${index + 1}：${hint}`)))
                      : null,
                    tutor.score !== null
                      ? h('div', {
                        key: 'score',
                        style: {
                          display: 'flex',
                          alignItems: 'baseline',
                          gap: '10px',
                          padding: '10px 12px',
                          borderRadius: '10px',
                          background: 'rgba(250,204,21,.14)',
                        },
                      }, [
                        h('span', { key: 'v', style: { fontSize: '22px', fontWeight: 700, color: '#b45309' } }, String(tutor.score)),
                        h('span', { key: 'u', style: { fontSize: '12px', color: '#92400e' } }, '分'),
                        h('span', { key: 'h', style: { flex: '1 1 auto', fontSize: '12.5px', color: '#92400e' } }, '本轮已完成'),
                      ])
                      : null,
                    tutor.score !== null && tutor.reference
                      ? h('div', {
                        key: 'reference',
                        style: {
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                          padding: '12px 14px',
                          borderRadius: '10px',
                          background: 'rgba(16,185,129,.08)',
                          border: '1px solid rgba(16,185,129,.28)',
                        },
                      }, [
                        h('div', {
                          key: 'label',
                          style: { fontSize: '11px', fontWeight: 700, letterSpacing: '.08em', color: '#047857' },
                        }, '参考要点'),
                        h('div', {
                          key: 'text',
                          style: { fontSize: '13px', lineHeight: 1.9, color: '#064e3b', whiteSpace: 'pre-wrap' },
                        }, tutor.reference),
                      ])
                      : null,
                    tutor.score !== null && tutor.reply
                      ? h('div', {
                        key: 'fb-label',
                        style: { fontSize: '11px', fontWeight: 700, letterSpacing: '.08em', color: '#94a3b8', marginTop: '2px' },
                      }, '你的回答')
                      : null,
                    tutor.score !== null && tutor.reply
                      ? renderFeedback(tutor.reply)
                      : null,
                    tutor.reply && tutor.score === null
                      ? h('div', {
                        key: 'reply',
                        style: { fontSize: '12.5px', lineHeight: 1.8, color: '#334155', whiteSpace: 'pre-wrap' },
                      }, tutor.reply)
                      : null,
                    tutor.critique
                      ? h('div', {
                        key: 'critique',
                        style: {
                          padding: '12px 14px',
                          borderRadius: '10px',
                          background: 'rgba(250,204,21,.10)',
                          border: '1px solid rgba(250,204,21,.32)',
                        },
                      }, [
                        h('div', {
                          key: 'l',
                          style: { fontSize: '11px', fontWeight: 700, letterSpacing: '.08em', color: '#92400e', marginBottom: '4px' },
                        }, `第 ${Math.max(1, Math.min(3, (tutor.turns?.length ?? 1)))} 层点评`),
                        h('div', {
                          key: 't',
                          style: { fontSize: '13px', lineHeight: 1.9, color: '#78350f', whiteSpace: 'pre-wrap' },
                        }, tutor.critique),
                      ])
                      : null,
                    tutor.awaitingNext
                      ? h('div', {
                        key: 'next-layer',
                        style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '14px' },
                      }, [
                        h('span', {
                          key: 'retry',
                          onClick: () => (tutor.busy ? null : retryLayer()),
                          style: {
                            cursor: tutor.busy ? 'default' : 'pointer',
                            fontSize: '12px',
                            color: '#94a3b8',
                            textDecoration: 'underline',
                            textUnderlineOffset: '3px',
                            userSelect: 'none',
                          },
                        }, '重新回答'),
                        h('button', {
                          key: 'go',
                          onClick: () => (((tutor.turns?.length ?? 0) >= 3) ? finalScore() : nextLayer()),
                          disabled: tutor.busy,
                          style: {
                            fontSize: '12.5px',
                            fontWeight: 600,
                            padding: '8px 18px',
                            borderRadius: '999px',
                            border: 'none',
                            cursor: tutor.busy ? 'default' : 'pointer',
                            color: '#ffffff',
                            background: tutor.busy ? '#94a3b8' : '#0284c7',
                          },
                        }, tutor.busy
                          ? '处理中…'
                          : ((tutor.turns?.length ?? 0) >= 3
                            ? '查看评分'
                            : `进入第 ${Math.min(3, (tutor.turns?.length ?? 0) + 1)} 层`)),
                      ])
                      : null,
                    tutor.question && tutor.score === null
                      ? h('div', { key: 'input-wrap', style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
                        h('textarea', {
                          key: 'ta',
                          value: tutor.answer,
                          onChange: (event) => setTutor({ ...tutor, answer: event.target.value }),
                          placeholder: '用你自己的话讲出来，讲得像给外行听…',
                          style: {
                            width: '100%',
                            boxSizing: 'border-box',
                            minHeight: '124px',
                            padding: '10px 12px',
                            fontSize: '13px',
                            lineHeight: 1.8,
                            color: '#0f172a',
                            background: '#f8fafc',
                            border: '1px solid rgba(15,23,42,.14)',
                            borderRadius: '10px',
                            resize: 'vertical',
                            outline: 'none',
                            fontFamily: 'inherit',
                          },
                        }),
                        h('div', { key: 'btns', style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
                          h('button', {
                            key: 'submit',
                            onClick: () => answerTutor(),
                            disabled: tutor.busy || !tutor.answer.trim(),
                            style: {
                              fontSize: '12.5px',
                              fontWeight: 600,
                              padding: '7px 16px',
                              borderRadius: '999px',
                              border: 'none',
                              cursor: tutor.busy || !tutor.answer.trim() ? 'default' : 'pointer',
                              color: '#ffffff',
                              background: tutor.busy || !tutor.answer.trim() ? '#94a3b8' : '#0284c7',
                            },
                          }, tutor.busy ? '评分中…' : `提交第 ${Math.max(1, Math.min(3, (tutor.turns?.length ?? 0) + 1))} 层`),
                          h('button', {
                            key: 'hint',
                            onClick: () => askHint(),
                            disabled: tutor.hintBusy,
                            style: {
                              fontSize: '12px',
                              padding: '7px 14px',
                              borderRadius: '999px',
                              cursor: tutor.hintBusy ? 'default' : 'pointer',
                              color: '#075985',
                              background: 'rgba(2,132,199,.10)',
                              border: '1px solid rgba(2,132,199,.28)',
                            },
                          }, tutor.hintBusy ? '想提示…' : ((tutor.hints?.length ?? 0) ? '再给一点提示' : '给点提示')),
                          h('button', {
                            key: 'mic',
                            onClick: () => (recording ? stopRec() : startRec()),
                            disabled: asrBusy,
                            style: {
                              fontSize: '12px',
                              padding: '7px 14px',
                              borderRadius: '999px',
                              cursor: asrBusy ? 'default' : 'pointer',
                              color: recording ? '#b91c1c' : '#0f172a',
                              background: recording ? 'rgba(185,28,28,.10)' : 'rgba(15,23,42,.05)',
                              border: '1px solid ' + (recording ? 'rgba(185,28,28,.35)' : 'rgba(15,23,42,.14)'),
                            },
                          }, asrBusy ? '转写中…' : (recording ? '■ 停止' : '🎤 说话')),
                          h('button', {
                            key: 'skip',
                            onClick: () => nextInChapter(arena, null),
                            style: {
                              fontSize: '12px',
                              padding: '7px 14px',
                              borderRadius: '999px',
                              cursor: 'pointer',
                              color: '#475569',
                              background: 'transparent',
                              border: '1px solid rgba(15,23,42,.14)',
                            },
                          }, '换一个问题'),
                        ]),
                      ])
                      : null,
                    tutor.score !== null
                      ? h('div', { key: 'next', style: { display: 'flex', gap: '8px' } }, [
                        h('button', {
                          key: 'go',
                          onClick: () => nextInChapter(arena, null),
                          style: {
                            fontSize: '12.5px',
                            fontWeight: 600,
                            padding: '7px 16px',
                            borderRadius: '999px',
                            border: 'none',
                            cursor: 'pointer',
                            color: '#ffffff',
                            background: '#0284c7',
                          },
                        }, '下一个话题'),
                        h('button', {
                          key: 'to-quiz',
                          onClick: () => {
                            const chapter = (memory.chapters ?? []).find((row) => row.id === arena);
                            setArena(null);
                            setTutor(null);
                            if (chapter) startQuiz(chapter);
                          },
                          style: {
                            fontSize: '12.5px',
                            fontWeight: 600,
                            padding: '7px 16px',
                            borderRadius: '999px',
                            border: '1px solid rgba(180,83,9,.35)',
                            background: 'rgba(180,83,9,.08)',
                            color: '#b45309',
                            cursor: 'pointer',
                          },
                        }, '接着做选择题'),
                      ])
                      : null,
                  ])
                  : h('div', {
                    key: 'chapters',
                    style: { display: 'flex', flexDirection: 'column', gap: '6px' },
                  }, [
                    ...(memory.chapters ?? []).map((chapter, index) => {
                    const total = chapter.topics.length;
                    const done = chapter.topics.filter((topic) => topic.score !== null).length;
                    const avg = done
                      ? Math.round(chapter.topics.filter((topic) => topic.score !== null).reduce((sum, topic) => sum + topic.score, 0) / done)
                      : 0;
                    const active = (activeSessions ?? []).find((item) => item.chapterId === chapter.id);
                    return h('div', {
                      key: chapter.id,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        flexShrink: 0,
                        padding: '9px 10px',
                        borderRadius: '9px',
                        background: index % 2 ? 'rgba(15,23,42,.02)' : 'transparent',
                      },
                    }, [
                      h('span', {
                        key: 'title',
                        style: {
                          flex: '1 1 auto',
                          minWidth: '0',
                          fontSize: '13px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        },
                      }, chapter.title),
                      h('span', {
                        key: 'p',
                        style: {
                          fontSize: '11.5px',
                          color: (total > 0 && done === total)
                            ? '#047857'
                            : (done ? '#b45309' : '#94a3b8'),
                          fontWeight: (total > 0 && done === total) ? 600 : 400,
                          fontVariantNumeric: 'tabular-nums',
                        },
                      }, `${done}/${total}${done ? ` · ${avg} 分` : ''}`),
                      h('button', {
                        key: 'go',
                        onClick: () => {
                          setChooser({ ...chapter, active: active ?? null });
                          setArena(chapter.id);
                          setTutor(null);
                          if (!active) setQuiz(null);
                        },
                        style: {
                          fontSize: '11.5px',
                          fontWeight: 600,
                          padding: '5px 12px',
                          borderRadius: '999px',
                          border: '1px solid rgba(2,132,199,.30)',
                          background: 'rgba(2,132,199,.10)',
                          color: '#0369a1',
                          cursor: 'pointer',
                        },
                      }, (total > 0 && done === total) ? '已完成' : (active ? '继续' : '开始强化')),
                      h('button', {
                        key: 'hist',
                        onClick: () => {
                          if (historyOpen && historyChapter === chapter.title) {
                            setHistoryOpen(false);
                            setDoneList(null);
                            return;
                          }
                          openHistory(chapter.title);
                        },
                        style: {
                          fontSize: '11.5px',
                          padding: '5px 12px',
                          borderRadius: '999px',
                          border: '1px solid rgba(15,23,42,.14)',
                          background: 'transparent',
                          color: '#475569',
                          cursor: 'pointer',
                        },
                      }, '记录'),
                    ]);
                    }),
                  ])),
          ]))
          : null,
      ]);
    }

    /* ------------------------------------------------ 属性画像（会话右上角） */

    function ProfilePanel() {
      const [data, setData] = useState(null);
      const [flash, setFlash] = useState({});
      const [error, setError] = useState('');
      const [loading, setLoading] = useState(true);
      const [visible, setVisible] = useState(false);
      const [detail, setDetail] = useState(null);
      const [detailLoading, setDetailLoading] = useState('');
      const [dragTitle, setDragTitle] = useState('');
      const [dropTarget, setDropTarget] = useState('');
      const detailRef = useRef(null);
      const [pulses, setPulses] = useState([]);
      const [radarFlashes, setRadarFlashes] = useState([]);
      const [freshNotes, setFreshNotes] = useState([]);
      const radarTurnRef = useRef(0);
      const radarBinMapRef = useRef(new Map());
      const radarRatioRef = useRef(new Map());
      const radarHitRef = useRef(new Map());
      const radarPendingRef = useRef({ turn: 0, bins: new Map(), hits: [], timer: null });
      const pulseCursor = useRef(0);
      const prevDomainsRef = useRef(null);

      useEffect(() => {
        let alive = true;
        const pull = async () => {
          try {
            const response = await fetch('/dsh-brain/pulses?since=' + pulseCursor.current, { cache: 'no-store' });
            const payload = await response.json();
            if (!alive || !payload) return;
            // 新记忆标记不依赖"有没有新脉冲"，必须放在提前返回之前
            if (Array.isArray(payload.fresh)) setFreshNotes(payload.fresh.slice(-8));
            if (!Array.isArray(payload.pulses) || !payload.pulses.length) return;
            pulseCursor.current = Math.max(pulseCursor.current, ...payload.pulses.map((row) => row.at ?? 0));
            setPulses((prev) => [...prev, ...payload.pulses].slice(-60));
            // 命中一到就闪：不等雷达那边的轮次
            const map = radarBinMapRef.current;
            if (map && map.size) {
              const pending = radarPendingRef.current;
              let touchedTurn = 0;
              for (const row of (payload.events ?? [])) {
                const turn = Number(row.turn ?? 0);
                if (!turn) continue;                       // 没有轮次的历史事件直接忽略
                if (turn > pending.turn) {                 // 新一轮：清空上一轮
                  pending.turn = turn;
                  pending.bins.clear();
                  pending.hits = [];
                }
                if (turn !== pending.turn) continue;       // 旧轮事件丢弃
                const rel = String(row.rel ?? '').replace(/\\/g, '/');
                const index = map.get(rel);
                if (index === undefined) continue;
                const hitInfo = radarHitRef.current.get(rel) ?? null;
                const ratio = Number(hitInfo?.ratio ?? radarRatioRef.current.get(rel) ?? 1);
                const gnorm = Number(hitInfo?.gnorm ?? ratio);
                const angle = Number(hitInfo?.angle ?? NaN);
                const slot = pending.bins.get(index) ?? { count: 0, ratios: [] };
                slot.count += 1;
                slot.ratios.push(Math.max(0.08, Math.min(1, Number.isFinite(ratio) ? ratio : 1)));
                pending.bins.set(index, slot);
                pending.hits.push({ index, ratio, gnorm, angle });
                touchedTurn = turn;
              }
              if (touchedTurn && pending.bins.size) {
                clearTimeout(pending.timer);
                // 等这批命中齐了再落点，避免一条条往外冒
                pending.timer = setTimeout(() => {
                  // 每轮最多 4 个向量：各用自己的极坐标角度落点
                  const hits = Array.isArray(pending.hits) ? pending.hits.slice(-4) : [];
                  const dots = hits.map((hit, order) => ({
                    key: 'turn-' + pending.turn + '-' + order,
                    at: Date.now(),
                    index: Number(hit.index ?? 0),
                    order,
                    total: 1,
                    ratio: Math.max(0.08, Math.min(1, Number(hit.ratio ?? 1))),
                    gnorm: Math.max(0.04, Math.min(1, Number(hit.gnorm ?? hit.ratio ?? 1))),
                    angle: Number.isFinite(hit.angle) ? hit.angle : null,
                    source: 'user',
                  }));
                  setRadarFlashes(dots);                   // 替换，不累加
                }, 600);
              }
            }
          } catch {
            /* 忽略 */
          }
        };
        pull();
        const timer = setInterval(pull, 1200);
        const prune = setInterval(() => {
          const radarFlashCut = Date.now() - 9000;
          setRadarFlashes((prev) => prev.filter((row) => Number(row.at ?? 0) > radarFlashCut));
          const freshCut = Date.now() - 60000;
          setFreshNotes((prev) => prev.filter((row) => Number(row.at ?? 0) > freshCut));
          const cut = Date.now() - 14000;
          setPulses((prev) => prev.filter((row) => (row.at ?? 0) > cut));
        }, 2500);
        return () => {
          alive = false;
          clearInterval(timer);
          const pendingTimer = radarPendingRef.current?.timer;
          if (pendingTimer) clearTimeout(pendingTimer);
          clearInterval(prune);
        };
      }, []);

      useEffect(() => {
        let alive = true;
        const load = () => {
          // 宿主还没升级时 /radar 不存在，退回旧接口，别把雷达弄没了
          const grab = async () => {
            try {
              const res = await fetch('/dsh-brain/radar', { cache: 'no-store' });
              if (res.ok) {
                const payload = await res.json();
                if (payload?.ok) return payload;
              }
            } catch {
              /* 忽略 */
            }
            try {
              const res = await fetch('/dsh-brain/profile', { cache: 'no-store' });
              return res.ok ? await res.json() : null;
            } catch {
              return null;
            }
          };
          grab()
            .then((payload) => {
              if (!alive) return;
              setLoading(false);
              if (!payload) return;
              if (payload.error) setError(payload.error);
              else {
                setError('');
                // 对比上一次的覆盖值，找出刚变化的分支，闪几下
                const previous = prevDomainsRef.current;
                const nextDomains = Array.isArray(payload.domains) ? payload.domains : [];
                if (previous) {
                  const changed = {};
                  const now = Date.now();
                  for (const domain of nextDomains) {
                    const before = previous.get(domain.name);
                    if (before === undefined) {
                      if ((domain.coverage ?? 0) > 0) changed[domain.name] = now;
                    } else if (Math.abs((before.coverage ?? 0) - (domain.coverage ?? 0)) > 0.4
                      || Math.abs((before.mastery ?? 0) - (domain.mastery ?? 0)) > 0.4) {
                      changed[domain.name] = now;
                    }
                  }
                  if (Object.keys(changed).length) {
                    setFlash((prev) => ({ ...prev, ...changed }));
                    setTimeout(() => {
                      setFlash((prev) => {
                        const keep = {};
                        for (const [name, at] of Object.entries(prev)) {
                          if (now - at < 3200) keep[name] = at;
                        }
                        return keep;
                      });
                    }, 3400);
                  }
                }
                prevDomainsRef.current = new Map(nextDomains.map((domain) => [domain.name, domain]));
                if (Array.isArray(payload.bins)) {
                  // 16 个固定方向：每个方向 ±11.25°，不再用聚类标签
                  const bins = payload.bins.map((bin) => ({
                    name: String(bin.label || '').slice(0, 14),
                    coverage: Math.max(0, Math.min(100, Number(bin.ratio ?? 0))),
                    mastery: 0,
                    count: Number(bin.count ?? 0),
                    recent: Number(bin.recent ?? 0),
                    lastSource: String(bin.lastSource ?? ''),
                    notes: Array.isArray(bin.items) ? bin.items : (bin.titles ?? []).map((title) => ({ title, rel: '' })),
                  }));
                  // 建立「笔记路径 → 方向」映射，脉冲一到就能立刻落到正确的方向
                  const map = new Map();
                  const ratioMap = new Map();
                  const hitMap = new Map();
                  for (const bin of payload.bins ?? []) {
                    for (const item of bin.items ?? []) {
                      const rel = String(item.rel ?? '').replace(/\\/g, '/');
                      if (!rel) continue;
                      map.set(rel, Number(bin.index ?? 0));
                      ratioMap.set(rel, Number(item.ratio ?? 1));
                      hitMap.set(rel, { ratio: Number(item.ratio ?? 1), gnorm: Number(item.gnorm ?? item.ratio ?? 1), angle: Number(item.angle ?? NaN) });
                    }
                  }
                  radarBinMapRef.current = map;
                  radarRatioRef.current = ratioMap;
                  radarHitRef.current = hitMap;
                  // 被过滤的笔记：单独的角度表，脉冲照样能落位
                  if (Array.isArray(payload.hiddenAngles)) {
                    const maxDist = payload.hiddenAngles.reduce((s, row) => Math.max(s, Number(row[2] ?? 0)), 0) || 1;
                    for (const row of payload.hiddenAngles) {
                      const rel = String(row[0] ?? '');
                      if (!rel || hitMap.has(rel)) continue;
                      hitMap.set(rel, {
                        ratio: Math.max(0.08, Math.min(1, Number(row[2] ?? 0) / maxDist)),
                        gnorm: Math.max(0.04, Math.min(1, Number(row[2] ?? 0) / maxDist)),
                        angle: Number(row[1] ?? NaN),
                        hidden: true,
                      });
                    }
                    radarHitRef.current = hitMap;
                  }
                  radarTurnRef.current = Number(payload.turn ?? 0);
                  setData({ domains: bins, totals: { notes: payload.total ?? 0 }, radar: true });
                } else {
                  setData(payload);
                }
              }
            })
            .catch(() => {});
        };
        load();
        const timer = setInterval(load, 8000);
        const onScored = () => load();
        window.addEventListener('dsh-brain-scored', onScored);
        window.addEventListener('dsh-brain-captured', onScored);
        const id = requestAnimationFrame(() => setVisible(true));
        return () => {
          alive = false;
          cancelAnimationFrame(id);
          clearInterval(timer);
          window.removeEventListener('dsh-brain-scored', onScored);
          window.removeEventListener('dsh-brain-captured', onScored);
        };
      }, []);

      useEffect(() => {
        if (!detail) return undefined;
        const onDown = (event) => {
          const node = detailRef.current;
          if (node && node.contains(event.target)) return;
          setDetail(null);
        };
        document.addEventListener('mousedown', onDown, true);
        return () => document.removeEventListener('mousedown', onDown, true);
      }, [detail]);

      const openDomain = async (name) => {
        setDetailLoading(name);
        try {
          const response = await fetch(`/dsh-brain/domain?name=${encodeURIComponent(name)}`, { cache: 'no-store' });
          const payload = await response.json();
          setDetail(payload);
        } catch (err) {
          setDetail({ name, notes: [], error: String(err.message || err) });
        } finally {
          setDetailLoading('');
        }
      };

      const moveNote = async (title, domain) => {
        try {
          const response = await fetch('/dsh-brain/domain/move', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title, domain }),
          });
          const payload = await response.json();
          if (!payload.ok) throw new Error(payload.error || '移动失败');
          setData({ domains: payload.domains, totals: payload.totals });
          setDetail(null);
        } catch (err) {
          setDetail({ name: domain, notes: [], error: String(err.message || err) });
        }
      };

      const domains = data?.domains ?? [];
      const totals = data?.totals ?? {};
      if (error || !domains.length) {
        return h('div', {
          style: {
            position: 'fixed',
            top: 'calc(58px + 2cm)',
            right: 'calc(12px + 0.5cm)',
            zIndex: 900,
            fontSize: '11px',
            color: 'var(--dsw-alias-label-tertiary)',
            pointerEvents: 'none',
          },
        }, error ? ('雷达加载失败：' + error) : (loading ? '正在计算…' : '雷达暂无数据'));
      }

      const size = 196;
      const cx = size / 2;
      const cy = size / 2 + 4;
      const radius = 66;
      const point = (index, value) => {
        const angle = -Math.PI / 2 + (index * 2 * Math.PI) / Math.max(domains.length, 1);
        const r = (radius * Math.max(0, Math.min(100, value))) / 100;
        return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
      };
      const polygon = (key) => domains.map((_, i) => point(i, domains[i][key]).join(',')).join(' ');

      const domainIndex = new Map(domains.map((domain, i) => [domain.name, i]));
      const pulseDots = (() => {
        const dots = [];
        const radarMode = Boolean(data?.radar && Array.isArray(data?.domains));

        if (radarMode) {
          // 本轮闪光：方向和个数只看这一轮；离中心远近看该方向近三天累计
          for (const flash of radarFlashes) {
            const index = Number(flash.index ?? 0);
            const bin = data.domains[index];
            const count = Math.max(1, data.domains.length);
            const step = (Math.PI * 2) / count;
            const base = -Math.PI / 2 + ((index + 0.5) * step);
            // host 给的 angle 是数学角（0° = 第一主成分正方向）
            // 雷达图把 0° 画在正上方：屏幕角 = -90° + 数学角；屏幕 y 向下，所以数学逆时针 => 屏幕顺时针
            const angleUsed = Number.isFinite(flash.angle)
              ? (-Math.PI / 2 + flash.angle)
              : base;
            // 归一化半径一律用正八边形的外接圆半径（所有方向相同），不按覆盖度缩放
            const ratio = Math.max(0.04, Math.min(1, Number(flash.ratio ?? 1)));
            const ring = Math.max(6, radius * ratio);
            const spread = flash.total > 1 ? (flash.order - (flash.total - 1) / 2) * 5 : 0;
            const tangent = angleUsed + Math.PI / 2;
            const x = cx + ring * Math.cos(angleUsed) + spread * Math.cos(tangent);
            const y = cy + ring * Math.sin(angleUsed) + spread * Math.sin(tangent);
            const color = flash.source === 'user' ? '#22c55e' : '#f59e0b';
            const r = Math.min(4.4, 2.0 + 0.4 * flash.total);
            dots.push(h('circle', {
              key: 'radar-' + flash.key,
              cx: x,
              cy: y,
              r,
              fill: color,
              style: {
                animation: 'dshPulseBlink 760ms ease-in-out infinite',
                transformOrigin: x + 'px ' + y + 'px',
                filter: 'drop-shadow(0 0 3px ' + color + ')',
              },
            }));
          }
          return dots;
        }

        // 非雷达模式：保持原来的领域脉冲逻辑
        const groups = new Map();
        for (const pulse of pulses) {
          const index = domainIndex.get(pulse.domain);
          if (index === undefined) continue;
          const existing = groups.get(index);
          const recent = Number(pulse.recent ?? 0);
          const source = String(pulse.source ?? 'user');
          const at = Number(pulse.at ?? 0);
          if (existing) {
            existing.hits += 1;
            existing.recent = Math.max(existing.recent, recent);
            if (at >= existing.lastAt) {
              existing.lastSource = source;
              existing.lastAt = at;
            }
          } else {
            groups.set(index, { index, hits: 1, recent, lastSource: source, lastAt: at });
          }
        }
        groups.forEach((group, index) => {
          const base = -Math.PI / 2 + (index * 2 * Math.PI) / Math.max(domains.length, 1);
          const magnitude = group.recent > 0 ? group.recent : group.hits;
          const ratio = (2 / Math.PI) * Math.atan(magnitude / 12);
          const ring = Math.max(6, Math.min(radius, radius * ratio));
          const x = cx + ring * Math.cos(base);
          const y = cy + ring * Math.sin(base);
          const color = group.lastSource === 'user' ? '#22c55e' : '#f59e0b';
          const dotRadius = 1.5 + 1.7 * (Math.log1p(magnitude) / Math.log1p(10));
          dots.push(h('circle', {
            key: 'pulse-' + index,
            cx: x,
            cy: y,
            r: Math.min(3.6, dotRadius),
            fill: color,
            style: {
              animation: 'dshPulseBlink 900ms ease-in-out 3',
              transformOrigin: x + 'px ' + y + 'px',
              filter: 'drop-shadow(0 0 3px ' + color + ')',
            },
          }));
        });
        return dots;
      })();

      return h('div', {
        style: {
          position: 'fixed',
          top: 'calc(58px + 2cm)',
          right: 'calc(12px + 0.5cm)',
          width: `${size}px`,
          zIndex: 900,
          pointerEvents: 'none',
          opacity: visible ? 1 : 0,
          transform: visible ? 'translateY(0)' : 'translateY(-6px)',
          transition: 'opacity 420ms ease, transform 420ms ease',
          fontFamily: 'inherit',
          color: 'var(--dsw-alias-label-primary)',
        },
      }, [
        h('style', { key: 'pulse-kf' },
          '@keyframes dshPulseBlink{0%{opacity:.15;transform:scale(.6)}45%{opacity:1;transform:scale(1.15)}100%{opacity:.15;transform:scale(.6)}}@keyframes dshFreshBlink{0%,100%{opacity:.32;transform:scale(.92)}50%{opacity:1;transform:scale(1.08)}}'
          + '@keyframes dshVertexFlash{0%{opacity:0;transform:scale(.4)}40%{opacity:1;transform:scale(1.5)}100%{opacity:0;transform:scale(.9)}}'),
        h('div', {
          key: 'nums',
          style: {
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '10px',
            fontSize: '11.5px',
            fontWeight: 600,
            opacity: .8,
            marginBottom: '-2px',
          },
        }, [
          h('span', { key: 'c' }, `覆盖 ${totals.notes ?? 0} 篇`),
          h('span', { key: 'm' }, `掌握 ${totals.mastery ?? 0} 分`),
        ]),
        h('div', {
          key: 'legend',
          style: { display: 'flex', justifyContent: 'flex-end', gap: '10px', fontSize: '10px', opacity: .7, marginTop: '2px' },
        }, [
          h('span', { key: 'u', style: { display: 'inline-flex', alignItems: 'center', gap: '3px' } }, [
            h('span', { key: 'd', style: { width: '6px', height: '6px', borderRadius: '50%', background: '#22c55e' } }),
            '用户命中',
          ]),
          h('span', { key: 'a', style: { display: 'inline-flex', alignItems: 'center', gap: '3px' } }, [
            h('span', { key: 'd', style: { width: '6px', height: '6px', borderRadius: '50%', background: '#f59e0b' } }),
            'DSH 检索',
          ]),
        ]),
        h('svg', {
          key: 'chart',
          width: '100%',
          viewBox: `0 0 ${size} ${Math.ceil(cy + radius + 22)}`,
          style: { display: 'block', overflow: 'visible' },
        }, [
          ...[25, 50, 75, 100].map((ring) => h('polygon', {
            key: `ring-${ring}`,
            points: domains.map((_, i) => {
              const angle = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(domains.length, 1);
              const r = (radius * ring) / 100;
              return `${cx + r * Math.cos(angle)},${cy + r * Math.sin(angle)}`;
            }).join(' '),
            fill: 'none',
            stroke: 'rgba(148,163,184,.18)',
            strokeWidth: 0.7,
          })),
          ...domains.map((_, i) => {
            const angle = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(domains.length, 1);
            return h('line', {
              key: `axis-${i}`,
              x1: cx,
              y1: cy,
              x2: cx + radius * Math.cos(angle),
              y2: cy + radius * Math.sin(angle),
              stroke: 'rgba(148,163,184,.16)',
              strokeWidth: 0.7,
            });
          }),
          h('polygon', {
            key: 'coverage',
            points: polygon('coverage'),
            fill: 'rgba(56,189,248,.20)',
            stroke: 'rgba(56,189,248,.85)',
            strokeWidth: 1.2,
          }),
          h('polygon', {
            key: 'mastery',
            points: polygon('mastery'),
            fill: 'none',
            stroke: 'rgba(250,204,21,.8)',
            strokeWidth: 1,
            strokeDasharray: '3 3',
          }),
          ...pulseDots,
          // 刚新增的记忆：对应方向顶点闪 60 秒，5 秒一个周期
          ...freshNotes.map((row, i) => {
            const bin = Number(row.bin ?? -1)
            if (bin < 0 || bin >= domains.length) return null
            const angle = -Math.PI / 2 + (bin * 2 * Math.PI) / Math.max(domains.length, 1)
            const coverage = Math.max(0, Math.min(100, Number(domains[bin]?.coverage ?? 0)))
            const ring = Math.max(6, (radius * coverage) / 100)
            const x = cx + ring * Math.cos(angle)
            const y = cy + ring * Math.sin(angle)
            return h('circle', {
              key: 'fresh-note-' + i,
              cx: x,
              cy: y,
              r: 8.0,
              fill: 'rgba(56,189,248,.16)',
              stroke: '#38bdf8',
              strokeWidth: 1.6,
              style: {
                animation: 'dshFreshBlink 5s ease-in-out infinite',
                transformOrigin: x + 'px ' + y + 'px',
              },
            })
          }),
          ...domains.map((domain, i) => {
            const angle = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(domains.length, 1);
            const lx = cx + (radius + 16) * Math.cos(angle);
            const ly = cy + (radius + 16) * Math.sin(angle) + 3;
            const anchor = Math.abs(Math.cos(angle)) < 0.35 ? 'middle' : (Math.cos(angle) > 0 ? 'start' : 'end');
            return h('text', {
              key: `label-${i}`,
              x: lx,
              y: ly,
              textAnchor: anchor,
              fill: dropTarget === domain.name
                ? '#38bdf8'
                : (detail?.name === domain.name ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)'),
              fontSize: 8.5,
              style: { cursor: 'pointer', pointerEvents: 'auto' },
              onClick: () => setDetail({ name: domain.name, notes: domain.notes ?? [], count: domain.count ?? (domain.notes ?? []).length }),
              onDragOver: (event) => {
                if (!dragTitle) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                if (dropTarget !== domain.name) setDropTarget(domain.name);
              },
              onDragLeave: () => {
                if (dropTarget === domain.name) setDropTarget('');
              },
              onDrop: (event) => {
                event.preventDefault();
                const title = dragTitle || event.dataTransfer.getData('text/plain');
                setDropTarget('');
                if (title) moveNote(title, domain.name);
              },
            }, domain.name);
          }),
        ]),
        detail
          ? h('div', {
            key: 'detail',
            ref: detailRef,
            style: {
              marginTop: '8px',
              maxHeight: '46vh',
              overflowY: 'auto',
              borderRadius: '10px',
              border: '1px solid rgba(15,23,42,.10)',
              background: '#ffffff',
              color: '#0f172a',
              boxShadow: '0 12px 28px rgba(2,6,23,.35)',
              padding: '8px 10px',
              pointerEvents: 'auto',
              fontSize: '10.5px',
            },
          }, [
            h('div', {
              key: 'head',
              style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' },
            }, [
              h('span', { key: 't', style: { fontWeight: 600, fontSize: '11.5px' } }, (detail.count ?? detail.notes?.length ?? 0) + ' 篇'),
              h('span', { key: 'c', style: { opacity: .55 } }, '该方向的全部笔记'),
            ]),
            detail.error
              ? h('div', { key: 'err', style: { color: '#dc2626' } }, detail.error)
              : (detail.notes ?? []).map((note) => h('div', {
                key: note.rel,
                draggable: true,
                onDragStart: (event) => {
                  setDragTitle(note.title);
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', note.title);
                },
                onDragEnd: () => { setDragTitle(''); setDropTarget(''); },
                style: {
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: '6px',
                  padding: '3px 0',
                  borderTop: '1px solid rgba(15,23,42,.07)',
                  cursor: 'grab',
                },
              }, [
                h('span', {
                  key: 'n',
                  style: {
                    flex: '1 1 auto',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    opacity: .85,
                  },
                }, note.title),
                (() => {
                  const label = note.isWeread && note.lastRead
                    ? '读 ' + note.lastRead.slice(5, 10).replace('-', '.')
                    : note.updated
                      ? new Date(note.updated).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }).replace('/', '.')
                      : '';
                  if (!label) return null;
                  return h('span', {
                    key: 'u',
                    style: { opacity: .45, fontSize: '9.5px', fontVariantNumeric: 'tabular-nums', flex: '0 0 auto' },
                  }, label);
                })(),
                h('span', { key: 'c', style: { opacity: .5, fontVariantNumeric: 'tabular-nums', flex: '0 0 auto' } }, `${note.chunks}`),
                note.mastered
                  ? h('span', { key: 's', style: { color: '#b45309', fontVariantNumeric: 'tabular-nums', fontWeight: 600 } }, `${note.score}`)
                  : null,
              ])),
          ])
          : null,
      ]);
    }

    /* ------------------------------------------------ 写想法（全局页） */

    const locateQuoteLocal = (haystack, quote) => {
      const rawQuote = String(quote ?? '').trim();
      if (!rawQuote) return null;
      const at = haystack.indexOf(rawQuote);
      if (at > -1) return { at, len: rawQuote.length };
      const squeezed = rawQuote.replace(/\s+/g, ' ');
      const at2 = haystack.indexOf(squeezed);
      if (at2 > -1) return { at: at2, len: squeezed.length };
      const stripped = rawQuote.replace(/\s+/g, '');
      if (!stripped) return null;
      let count = 0;
      let startIdx = -1;
      let endIdx = -1;
      for (let i = 0; i < haystack.length; i += 1) {
        if (/\s/.test(haystack[i])) continue;
        if (count === 0) startIdx = i;
        if (count === stripped.length - 1) {
          endIdx = i + 1;
          break;
        }
        count += 1;
      }
      if (startIdx > -1 && endIdx > startIdx && haystack.slice(startIdx, endIdx).replace(/\s+/g, '') === stripped) {
        return { at: startIdx, len: endIdx - startIdx };
      }
      return null;
    };

    function AnnotatedReader(props) {
      const items = props.items ?? [];

      // 每段按句子切成流：文字/高光/批注卡交替出现，卡片紧跟它批的那句
      const flow = React.useMemo(() => {
        const text = String(props.text ?? '');
        const paragraphs = text.split(/\n{1,}/).map((row) => row.replace(/\s+$/, '')).filter((row) => row.trim());
        const used = new Set();
        const blocks = [];

        const sentenceEnd = (paragraph, from) => {
          for (let i = from; i < paragraph.length; i += 1) {
            if (/[。！？；]/.test(paragraph[i])) return i + 1;
          }
          return paragraph.length;
        };

        paragraphs.forEach((paragraph, pIndex) => {
          const hits = [];
          items.forEach((item, itemIndex) => {
            if (used.has(itemIndex)) return;
            const quote = String(item.quote ?? '').trim();
            if (!quote) return;
            const at = paragraph.indexOf(quote);
            if (at > -1) {
              hits.push({ at, len: quote.length, item, itemIndex });
              used.add(itemIndex);
            }
          });

          if (!hits.length) {
            blocks.push([{ kind: 'text', value: paragraph }]);
            return;
          }
          hits.sort((a, b) => a.at - b.at);

          let cursor = 0;
          let chunk = [];
          let cardCount = 0;

          const pushChunk = () => {
            if (chunk.length) blocks.push(chunk);
            chunk = [];
            cardCount = 0;
          };

          for (const hit of hits) {
            const cutAt = sentenceEnd(paragraph, hit.at + hit.len);
            const slice = paragraph.slice(cursor, cutAt);
            const relAt = Math.max(0, hit.at - cursor);
            if (relAt > 0) chunk.push({ kind: 'text', value: slice.slice(0, relAt) });
            chunk.push({ kind: 'mark', value: slice.slice(relAt, relAt + hit.len) });
            const after = slice.slice(relAt + hit.len);
            if (after) chunk.push({ kind: 'text', value: after });
            chunk.push({ kind: 'card', item: hit.item, itemIndex: hit.itemIndex });
            cursor = cutAt;
            cardCount += 1;
            if (cardCount >= 2) pushChunk();
          }
          if (cursor < paragraph.length) chunk.push({ kind: 'text', value: paragraph.slice(cursor) });
          pushChunk();
        });

        return { blocks, rest: items.filter((_, index) => !used.has(index)) };
      }, [props.text, items]);

      const card = (item, itemIndex) => h('div', {
        key: 'card-' + itemIndex,
        style: {
          margin: '2px 0 10px',
          padding: '7px 11px',
          borderRadius: '8px',
          borderLeft: '3px solid rgba(245,158,11,.8)',
          background: 'rgba(255,251,235,.85)',
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
        },
      }, [
        h('div', { key: 'n', style: { fontSize: '11.5px', lineHeight: 1.7, color: '#92400e' } }, item.note),
        item.with
          ? h('div', {
            key: 'w',
            style: {
              fontSize: '12px',
              lineHeight: 1.7,
              color: '#0c4a6e',
              background: '#ffffff',
              border: '1px solid rgba(56,189,248,.35)',
              borderRadius: '6px',
              padding: '5px 8px',
            },
          }, item.with)
          : null,
        h('div', { key: 'ops', style: { display: 'flex', gap: '14px' } }, [
          item.with
            ? h('span', {
              key: 'a',
              onClick: () => props.onApply(itemIndex),
              style: { cursor: 'pointer', fontSize: '11px', fontWeight: 600, color: '#0284c7', textDecoration: 'underline', textUnderlineOffset: '3px' },
            }, '替换')
            : null,
          h('span', {
            key: 'i',
            onClick: () => props.onIgnore(itemIndex),
            style: { cursor: 'pointer', fontSize: '11px', color: '#94a3b8' },
          }, '忽略'),
        ]),
      ]);

      return h('div', {
        key: 'reader',
        style: { flex: '1 1 auto', minHeight: '0', overflowY: 'auto', paddingRight: '4px' },
      }, [
        h('div', {
          key: 'header',
          style: { fontSize: '10.5px', letterSpacing: '.08em', color: '#94a3b8', marginBottom: '10px' },
        }, props.label ?? ''),
        ...flow.blocks.map((block, blockIndex) => h('div', {
          key: 'b-' + blockIndex,
          style: { marginBottom: '14px' },
        }, block.map((node, nodeIndex) => {
          if (node.kind === 'card') return card(node.item, node.itemIndex);
          if (node.kind === 'mark') {
            return h('span', {
              key: 'n-' + nodeIndex,
              style: {
                background: 'linear-gradient(180deg, rgba(250,204,21,0) 22%, rgba(250,204,21,.5) 22%)',
                borderBottom: '1.5px solid rgba(245,158,11,.8)',
                borderRadius: '2px',
                padding: '0 1px',
              },
            }, node.value);
          }
          return h('span', { key: 'n-' + nodeIndex, style: { fontSize: '13.5px', lineHeight: 2, color: '#0f172a', whiteSpace: 'pre-wrap' } }, node.value);
        }))),
        flow.rest.length
          ? h('div', { key: 'rest', style: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' } }, [
            h('div', { key: 'l', style: { fontSize: '10.5px', letterSpacing: '.08em', color: '#94a3b8' } }, '原文已变化，未能定位'),
            ...flow.rest.map((item) => card(item, items.indexOf(item))),
          ])
          : null,
      ]);
    }

    const trimOverlapLocal = (before, after, replacement) => {
      let out = String(replacement ?? '');
      if (!out) return out;
      const head = String(before ?? '');
      const tail = String(after ?? '');
      let best = 0;
      for (let len = Math.min(head.length, out.length, 30); len >= 4; len -= 1) {
        if (head.slice(head.length - len) === out.slice(0, len)) {
          best = len;
          break;
        }
      }
      if (best) out = out.slice(best);
      let back = 0;
      for (let len = Math.min(tail.length, out.length, 30); len >= 4; len -= 1) {
        if (tail.slice(0, len) === out.slice(out.length - len)) {
          back = len;
          break;
        }
      }
      if (back) out = out.slice(0, out.length - back);
      return out.trim();
    };

    const EXPLAIN_STORE = "dsh-brain-explain-sessions";
    const EXPLAIN_HL = "dsh-brain-explained";

    function explainKey(text) {
      return String(text ?? "").replace(/\s+/g, "").slice(0, 300);
    }

    function loadExplainStore() {
      try {
        const raw = window.localStorage.getItem(EXPLAIN_STORE);
        const list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    }

    function saveExplainStore(list) {
      try {
        window.localStorage.setItem(EXPLAIN_STORE, JSON.stringify(list.slice(-40)));
      } catch {
        /* 忽略 */
      }
    }

    function ExplainPopover() {
      const [panel, setPanel] = useState(null);
      const [draft, setDraft] = useState("");
      const storeRef = useRef(new Map());
      const styledRef = useRef(false);
      const cancelledRef = useRef(new Set());
      const panelRef = useRef(null);
      const boxRef = useRef(null);
      const savedRef = useRef(new Set());
      const [savedTick, setSavedTick] = useState(0);
      const [conceptView, setConceptView] = useState(null);
      const dragRef = useRef(null);
      const [saveState, setSaveState] = useState("idle");

      const removeEntry = () => {
        const current = panelRef.current;
        if (!current) return;
        storeRef.current.delete(explainKey(current.text));
        saveExplainStore([...storeRef.current.values()]);
        cancelledRef.current.add(current.id);
        setPanel(null);
        paint();
      };

      const dismiss = () => {
        const current = panelRef.current;
        if (current && current.loading) cancelledRef.current.add(current.id);
        setPanel(null);
      };

      const findFirstRange = (needle) => {
        try {
          const text = String(needle ?? "").trim();
          if (!text) return null;
          // 选中文本可能被行内标签切断、含多余空白、或大小写不同：依次退让着找
          const candidates = [];
          const pushCandidate = (value) => {
            const v = String(value ?? '');
            if (v.length >= 2 && !candidates.includes(v)) candidates.push(v);
          };
          pushCandidate(text);
          pushCandidate(text.replace(/\s+/g, ' ').trim());
          pushCandidate(text.replace(/\s+/g, ''));
          if (text.length > 24) {
            pushCandidate(text.slice(0, Math.max(16, Math.floor(text.length * 0.6))).trim());
            pushCandidate(text.slice(-Math.max(16, Math.floor(text.length * 0.6))).trim());
          }
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node) {
            const value = node.nodeValue || '';
            if (value) {
              for (const candidate of candidates) {
                let index = value.indexOf(candidate);
                if (index < 0) {
                  // 英文大小写差异
                  index = value.toLowerCase().indexOf(candidate.toLowerCase());
                }
                if (index >= 0) {
                  const range = document.createRange();
                  range.setStart(node, index);
                  range.setEnd(node, Math.min(value.length, index + candidate.length));
                  return range;
                }
              }
            }
            node = walker.nextNode();
          }
        } catch {
          /* 忽略 */
        }
        return null;
      };

      const paint = () => {
        try {
          if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight === "undefined") return;
          const ranges = [];
          for (const entry of storeRef.current.values()) {
            const range = findFirstRange(entry.text);
            if (range) ranges.push(range);
          }
          if (!ranges.length) return;
          CSS.highlights.set(EXPLAIN_HL, new Highlight(...ranges));
        } catch {
          /* 忽略 */
        }
      };

      const remember = (entry) => {
        storeRef.current.set(explainKey(entry.text), entry);
        saveExplainStore([...storeRef.current.values()]);
        paint();
      };

      useEffect(() => {
        if (!styledRef.current) {
          styledRef.current = true;
          try {
            const style = document.createElement("style");
            style.textContent = "::highlight(" + EXPLAIN_HL + "){text-decoration:underline dashed rgba(148,163,184,.85);text-decoration-thickness:1.6px;text-underline-offset:5px;}";
            document.head.appendChild(style);
          } catch {
            /* 忽略 */
          }
        }
        try {
          const rawSaved = window.localStorage.getItem("dsh-brain-explain-saved");
          if (rawSaved) for (const key of JSON.parse(rawSaved)) savedRef.current.add(key);
        } catch {
          /* 忽略 */
        }
        for (const entry of loadExplainStore()) {
          storeRef.current.set(explainKey(entry.text), entry);
        }
        const timer = setInterval(paint, 2500);
        setTimeout(paint, 600);
        return () => clearInterval(timer);
      }, []);

      // 点击位置 → 落在哪条已解释的文本里（按段落文字 + 偏移匹配，不依赖 Range 存活）
      // 某段文本在页面上的所有 Range（大小写不敏感）
      const rangesFor = (needle, limit = 12) => {
        const out = [];
        if (!needle) return out;
        try {
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node && out.length < limit) {
            const value = node.nodeValue || '';
            if (value.length >= needle.length) {
              let index = value.indexOf(needle);
              if (index < 0) index = value.toLowerCase().indexOf(needle.toLowerCase());
              if (index >= 0) {
                const range = document.createRange();
                range.setStart(node, index);
                range.setEnd(node, Math.min(value.length, index + needle.length));
                out.push(range);
              }
            }
            node = walker.nextNode();
          }
        } catch {
          /* 忽略 */
        }
        return out;
      };

      // 鼠标位置落在哪条已解释的文本上：直接用 Range 矩形判定，不依赖 caret API
      const entryAtPoint = (x, y) => {
        for (const entry of storeRef.current.values()) {
          const needle = String(entry.text ?? '');
          if (!needle) continue;
          for (const range of rangesFor(needle)) {
            let rects = [];
            try {
              rects = Array.from(range.getClientRects());
            } catch {
              rects = [];
            }
            for (const rect of rects) {
              if (x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2) {
                return entry;
              }
            }
          }
        }
        return null;
      };

      const renderBrainIcon = (saved, state) => {
        const color = saved ? "#0ea5e9" : "#38bdf8";
        return h("span", {
          key: "wrap",
          style: { position: "relative", display: "inline-flex", alignItems: "center" },
        }, [
          state === "saved"
            ? h("span", {
              key: "ring",
              style: {
                position: "absolute",
                inset: "-6px",
                borderRadius: "50%",
                border: "1px solid rgba(14,165,233,.75)",
                animation: "cfRing 620ms ease-out forwards",
                pointerEvents: "none",
              },
            })
            : null,
          h("svg", {
            key: "icon",
            width: "17",
            height: "17",
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: color,
            strokeWidth: "1.8",
            strokeLinecap: "round",
            strokeLinejoin: "round",
            style: {
              filter: "drop-shadow(0 0 " + (saved ? "3px" : "2px") + " " + (saved ? "rgba(14,165,233,.95)" : "rgba(56,189,248,.55)") + ")",
              opacity: saved ? 1 : 0.85,
              animation: state === "saving"
                ? "cfPulse 700ms ease-in-out infinite"
                : (state === "saved" ? "cfPop 420ms ease both" : "none"),
            },
          }, [
            h("path", { key: "l", d: "M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" }),
            h("path", { key: "r", d: "M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" }),
            h("path", { key: "m", d: "M12 5v13" }),
          ]),
        ]);
      };

      const saveToBrain = async () => {
        const current = panelRef.current;
        if (!current) return;
        const key = explainKey(current.text);
        if (savedRef.current.has(key)) return;
        setSaveState("saving");
        try {
          const response = await fetch('/dsh-brain/explain/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: current.text, around: current.around, thread: current.thread }),
          });
          const data = await response.json();
          if (!data.ok) {
            setSaveState("idle");
            return;
          }
          savedRef.current.add(key);
          setSaveState("saved");
          setTimeout(() => setSaveState("idle"), 1500);
          try {
            window.localStorage.setItem("dsh-brain-explain-saved", JSON.stringify([...savedRef.current]));
          } catch {
            /* 忽略 */
          }
          setSavedTick((n) => n + 1);
        } catch {
          setSaveState("idle");
        }
      };

      const ask = async (state, question) => {
        const thread = state.thread.slice();
        const next = [...thread, { role: "user", text: question }];
        setPanel({ ...state, thread: next, sending: true });
        try {
          const response = await fetch('/dsh-brain/explain/follow', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: state.text, around: state.around, history: thread, question }),
          });
          const data = await response.json();
          const answer = data.ok ? data.text : (data.error || "追问失败");
          const merged = [...next, { role: "ai", text: answer }];
          setPanel((prev) => (prev && prev.id === state.id ? { ...prev, sending: false, thread: merged } : prev));
          remember({ ...state, thread: merged });
        } catch (error) {
          const answer = String(error?.message ?? error);
          setPanel((prev) => (prev && prev.id === state.id
            ? { ...prev, sending: false, thread: [...next, { role: "ai", text: answer }] }
            : prev));
        }
      };

      useEffect(() => {
        const onClose = () => setPanel(null);
        window.addEventListener('dsh-brain-close-explain', onClose);
        return () => window.removeEventListener('dsh-brain-close-explain', onClose);
      }, []);

      useEffect(() => {
        const onDown = (event) => {
          if (event.target?.closest?.('[data-brain-ui]')) return;
          dismiss();
        };
        const onUp = (event) => {
          const target = event.target;
          if (document.querySelector('[data-brain-concepts]')) return;
          if (document.querySelector('[data-brain-sticky]')) return;
          const inIdea = Boolean(target?.closest?.('[data-brain-idea]'));
          if (target?.closest?.('[data-brain-ui]') && !inIdea) return;
          const field = target?.closest?.('textarea, input');
          if (field && !inIdea) return;
          if (!field && target?.closest?.('[contenteditable="true"]')) return;
          setTimeout(() => {
            const selection = window.getSelection();
            let text = String(selection?.toString() ?? '').trim();
            let fieldAround = '';
            if (!text && field && typeof field.selectionStart === 'number' && field.selectionEnd > field.selectionStart) {
              text = String(field.value ?? '').slice(field.selectionStart, field.selectionEnd).trim();
              fieldAround = String(field.value ?? '').slice(0, 4000);
            }
            if (!text || text.length < 2 || text.length > 300) {
              const hit = entryAtPoint(event.clientX, event.clientY);
              if (hit) {
                setDraft("");
                setPanel({
                  ...hit,
                  x: Math.min(window.innerWidth - 400, Math.max(12, event.clientX - 40)),
                  y: Math.min(window.innerHeight - 340, Math.max(12, event.clientY + 16)),
                  loading: false,
                  sending: false,
                  reopened: true,
                });
              }
              return;
            }
            let range = null;
            let rect = null;
            if (selection && selection.rangeCount > 0) {
              range = selection.getRangeAt(0);
              rect = range.getBoundingClientRect();
            }
            if (!rect || (rect.width === 0 && rect.height === 0)) {
              rect = { left: event.clientX, top: event.clientY, bottom: event.clientY, width: 0, height: 0 };
            }
            const x = Math.min(window.innerWidth - 400, Math.max(12, rect.left));
            const y = Math.min(window.innerHeight - 340, Math.max(12, rect.bottom + 10));
            const key = explainKey(text);
            const known = storeRef.current.get(key);
            if (known) {
              setDraft("");
              setPanel({ ...known, x, y, loading: false, sending: false, reopened: true });
              return;
            }
            // 向上找"整条消息"：取不超过 4000 字的最大祖先容器
            let around = fieldAround;
            let node = range ? range.startContainer : null;
            for (let depth = 0; depth < 10 && node; depth += 1) {
              if (node.nodeType === 1) {
                const content = String(node.innerText ?? '').trim();
                if (content.length >= text.length && content.length <= 4000) {
                  around = content;
                } else if (content.length > 4000) {
                  break;
                }
              }
              node = node.parentElement ?? node.parentNode;
            }
            const id = Date.now();
            setDraft("");
            setPanel({ id, text, around, x, y, thread: [], loading: true, sending: false, reopened: false });
            fetch('/dsh-brain/explain', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ text, around }),
            })
              .then((response) => response.json())
              .then((data) => {
                if (cancelledRef.current.has(id)) return;
                const answer = data.ok ? data.text : (data.error || "解释失败");
                const entry = { id, text, around, thread: [{ role: "ai", text: answer }], concepts: Array.isArray(data.concepts) ? data.concepts : [] };
                setPanel((prev) => (prev && prev.id === id ? { ...prev, loading: false, thread: entry.thread, concepts: entry.concepts } : prev));
                remember(entry);
              })
              .catch((error) => {
                setPanel((prev) => (prev && prev.id === id
                  ? { ...prev, loading: false, thread: [{ role: "ai", text: String(error?.message ?? error) }] }
                  : prev));
              });
          }, 20);
        };
        const onKey = (event) => {
          if (event.key === 'Escape') dismiss();
        };
        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('mouseup', onUp);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDown, true);
          document.removeEventListener('mouseup', onUp);
          document.removeEventListener('keydown', onKey);
        };
      }, []);

      panelRef.current = panel;
      if (panel && saveState === "saved" && !savedRef.current.has(explainKey(panel.text))) setSaveState("idle");
      useEffect(() => {
        const node = boxRef.current;
        if (!node || !panel) return;
        const rect = node.getBoundingClientRect();
        const margin = 12;
        let nextX = panel.x;
        let nextY = panel.y;
        if (rect.right > window.innerWidth - margin) nextX = Math.max(margin, window.innerWidth - rect.width - margin);
        if (rect.left < margin) nextX = margin;
        if (rect.bottom > window.innerHeight - margin) nextY = Math.max(margin, window.innerHeight - rect.height - margin);
        if (rect.top < margin) nextY = margin;
        if (nextX !== panel.x || nextY !== panel.y) setPanel((prev) => (prev ? { ...prev, x: nextX, y: nextY } : prev));
      }, [panel && panel.id, panel && panel.thread && panel.thread.length, panel && panel.loading]);

      if (!panel) return null;
      if (document.querySelector('[data-brain-concepts]')) return null;
      if (document.querySelector('[data-brain-sticky]')) return null;

      const submit = () => {
        const question = draft.trim();
        if (!question || panel.sending || panel.loading) return;
        setDraft("");
        ask(panel, question);
      };

      return h('div', {
        'data-brain-ui': '1',
        ref: boxRef,
        ref: boxRef,
        style: {
          position: 'fixed',
          left: panel.x + "px",
          top: panel.y + "px",
          width: "min(380px, calc(100vw - 24px))",
          maxHeight: "calc(100vh - 24px)",
          zIndex: 2147482970,
          borderRadius: '12px',
          background: 'rgba(255,255,255,.98)',
          border: '1px solid rgba(56,189,248,.35)',
          boxShadow: '0 16px 40px rgba(15,23,42,.18)',
          padding: "11px 13px 12px",
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          animation: 'dshBrainFade 140ms ease both',
        },
      }, [
        h('style', { key: 'kf' },
          '@keyframes cfPulse{0%,100%{transform:scale(1);opacity:.75}50%{transform:scale(1.18);opacity:1}}'
          + '@keyframes cfPop{0%{transform:scale(.7)}60%{transform:scale(1.25)}100%{transform:scale(1)}}'
          + '@keyframes cfRing{0%{transform:scale(.6);opacity:.9}100%{transform:scale(1.9);opacity:0}}'),
        h('div', {
          key: 'head',
          onMouseDown: (event) => {
            if (event.target.closest('[data-no-drag]')) return;
            dragRef.current = { dx: event.clientX - panel.x, dy: event.clientY - panel.y };
            event.preventDefault();
          },
          style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'move', userSelect: 'none' },
        }, [
          h('span', {
            key: 't',
            style: { fontSize: '10.5px', letterSpacing: '.1em', color: '#0284c7' },
          }, panel.reopened ? '解释这句话 · 继续上次' : '解释这句话'),
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('span', {
            key: 'save',
            title: savedRef.current.has(explainKey(panel.text)) ? '已存入第二大脑' : '存入第二大脑',
            onClick: saveToBrain,
            style: {
              cursor: savedRef.current.has(explainKey(panel.text)) ? "default" : "pointer",
              display: 'inline-flex',
              alignItems: 'center',
              gap: '3px',
              padding: '2px 3px',
              borderRadius: '6px',
            },
          }, [
            renderBrainIcon(savedRef.current.has(explainKey(panel.text)), saveState),
            saveState === "saving"
              ? h('span', { key: 'saving', style: { fontSize: '9.5px', color: '#0284c7' } }, '存入中…')
              : null,
            saveState === "saved"
              ? h('span', { key: 'saved', style: { fontSize: '9.5px', color: '#0ea5e9' } }, '已存入')
              : null,
            savedRef.current.has(explainKey(panel.text)) && saveState === 'idle'
              ? h('span', { key: 'ok', style: { fontSize: '9px', fontWeight: 700, color: '#0ea5e9' } }, '✓')
              : null,
          ]),
          h('span', {
            key: 'x',
            title: panel.loading ? '取消这次解释' : '删除这条解释',
            onClick: () => (panel.loading ? dismiss() : removeEntry()),
            style: {
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              padding: '2px 4px',
              borderRadius: '6px',
              userSelect: 'none',
            },
          }, h('svg', {
            key: 'icon',
            width: '15',
            height: '15',
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: '#ef4444',
            strokeWidth: '1.536',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }, [
            h('path', { key: 'lid', d: 'M3 6h18' }),
            h('path', { key: 'body', d: 'M8 6V4h8v2' }),
            h('path', { key: 'box', d: 'M6 6l1 14h10l1-14' }),
            h('path', { key: 'l1', d: 'M10 11v6' }),
            h('path', { key: 'l2', d: 'M14 11v6' }),
          ])),
        ]),
        h('div', {
          key: 'q',
          style: {
            fontSize: '11px',
            color: '#94a3b8',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          },
        }, '“' + panel.text + '”'),
        h('div', {
          key: 'thread',
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '7px',
            maxHeight: '260px',
            overflowY: 'auto',
            paddingRight: '2px',
          },
        }, [...(panel.loading ? [{ role: "ai", text: "正在想…" }] : []), ...panel.thread].map((row, index) => h('div', {
          key: "m-" + index,
          style: {
            fontSize: '12.5px',
            lineHeight: 1.85,
            whiteSpace: 'pre-wrap',
            color: row.role === 'user' ? '#0369a1' : '#1f2937',
            background: row.role === 'user' ? 'rgba(2,132,199,.07)' : 'transparent',
            borderRadius: '8px',
            padding: row.role === 'user' ? '5px 8px' : '0',
          },
        }, row.text))),
        panel.concepts && panel.concepts.length
          ? h('div', { key: 'concepts', style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' } }, [
            h('span', { key: 'l', style: { fontSize: '10px', color: '#64748b', letterSpacing: '.06em' } }, '联想'),
            ...panel.concepts.map((concept) => h('span', {
              key: concept.rel,
              onClick: async () => {
                setConceptView({ title: concept.title, text: '读取中…' });
                try {
                  const res = await fetch('/dsh-brain/note?path=' + encodeURIComponent(concept.rel) + '&body=1', { cache: 'no-store' });
                  const data = await res.json();
                  setConceptView({ title: data.title || concept.title, text: String(data.text ?? '').slice(0, 600) });
                } catch (error) {
                  setConceptView({ title: concept.title, text: String(error?.message ?? error) });
                }
              },
              title: concept.title + '（相关度 ' + concept.score.toFixed(2) + '）',
              style: {
                cursor: 'pointer',
                fontSize: '10.5px',
                color: '#0369a1',
                background: 'rgba(56,189,248,.12)',
                border: '1px solid rgba(56,189,248,.3)',
                borderRadius: '9999px',
                padding: '2px 8px',
                whiteSpace: 'nowrap',
                maxWidth: '180px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            }, concept.title)),
          ])
          : null,
        conceptView
          ? h('div', {
            key: 'concept-view',
            style: {
              borderTop: '1px solid rgba(15,23,42,.08)',
              paddingTop: '6px',
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
            },
          }, [
            h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
              h('span', { key: 't', style: { flex: '1 1 auto', fontSize: '11px', fontWeight: 600, color: '#0f172a' } }, conceptView.title),
              h('span', { key: 'x', onClick: () => setConceptView(null), style: { fontSize: '10.5px', color: '#94a3b8', cursor: 'pointer' } }, '收起'),
            ]),
            h('div', { key: 'b', style: { fontSize: '11.5px', lineHeight: 1.75, color: '#334155', maxHeight: '180px', overflowY: 'auto', whiteSpace: 'pre-wrap' } }, conceptView.text),
          ])
          : null,
        h('div', {
          key: 'ask',
          style: { display: 'flex', gap: '6px', alignItems: 'center' },
        }, [
          h('input', {
            key: 'in',
            value: draft,
            placeholder: "继续问，直到明白",
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            },
            style: {
              flex: '1 1 auto',
              minWidth: '0',
              padding: '6px 9px',
              borderRadius: '8px',
              border: '1px solid rgba(15,23,42,.14)',
              fontSize: '12px',
              outline: 'none',
              background: '#ffffff',
            },
          }),
          h('span', {
            key: 'go',
            onClick: submit,
            style: {
              cursor: panel.sending || panel.loading ? "default" : "pointer",
              fontSize: '11.5px',
              fontWeight: 600,
              color: panel.sending || panel.loading ? "#94a3b8" : "#0284c7",
              padding: '4px 6px',
            },
          }, panel.sending ? '…' : '发送'),
        ]),
      ]);
    }
    // 投影面缓存：谁提过问题，就把那一面存下来，下次打开直接复现
    // 两个投影场的内存缓存：再次打开先用它渲染，后台再刷新
    const fieldCache = { concepts: null, memory: null };

    // 极坐标平衡：各轴按 MAD 宽度缩放，极点移到几何中位数（Weiszfeld ≤ 16 次）
    const balanceAngles = (rows) => {
      const as = rows.map((row) => Number(row.a ?? 0));
      const bs = rows.map((row) => Number(row.b ?? 0));
      const median = (values) => {
        const sorted = [...values].sort((x, y) => x - y);
        const mid = sorted.length >> 1;
        return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      };
      const madWidth = (values) => {
        const m = median(values);
        const mad = median(values.map((v) => Math.abs(v - m)));
        if (mad > 1e-12) return mad / 0.67448975;
        const mean = values.reduce((s, v) => s + v, 0) / Math.max(values.length, 1);
        const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(values.length, 1));
        return sd > 1e-12 ? sd : 1;
      };
      if (!rows.length) return [];
      const wa = madWidth(as);
      const wb = madWidth(bs);
      const scaled = rows.map((row, i) => [as[i] / wa, bs[i] / wb]);
      const step = rows.length > 500 ? Math.max(1, Math.floor(rows.length / 500)) : 1;
      const sample = [];
      for (let i = 0; i < scaled.length; i += step) sample.push(scaled[i]);
      let ox = median(sample.map((p) => p[0]));
      let oy = median(sample.map((p) => p[1]));
      for (let iter = 0; iter < 16; iter += 1) {
        let numX = 0;
        let numY = 0;
        let den = 0;
        let coincident = 0;
        let resX = 0;
        let resY = 0;
        for (const [px, py] of scaled) {
          const dx = px - ox;
          const dy = py - oy;
          const d = Math.hypot(dx, dy);
          if (d < 1e-12) { coincident += 1; continue; }
          numX += px / d; numY += py / d; den += 1 / d;
          resX += dx / d; resY += dy / d;
        }
        if (coincident && Math.hypot(resX, resY) <= coincident) break;
        if (!den) break;
        const nx = numX / den;
        const ny = numY / den;
        if (Math.hypot(nx - ox, ny - oy) < 1e-6) { ox = nx; oy = ny; break; }
        ox = nx; oy = ny;
      }
      return scaled.map(([x, y]) => Math.atan2(y - oy, x - ox));
    };

    const planeStore = {
      load(key) {
        try {
          return JSON.parse(window.localStorage.getItem(key) || 'null');
        } catch {
          return null;
        }
      },
      save(key, text, rows) {
        try {
          window.localStorage.setItem(key, JSON.stringify({
            text: text || '',
            at: Date.now(),
            items: rows.map((row) => [row.rel, Number(Number(row.x ?? 0).toFixed(4)), Number(Number(row.y ?? 0).toFixed(4))]),
          }));
        } catch {
          /* 存不下就算了 */
        }
      },
      /** 把存下来的坐标贴回当前 items；一条都没对上就返回 null */
      apply(saved, items) {
        if (!Array.isArray(saved?.items) || !saved.items.length) return null;
        const map = new Map(saved.items.map(([rel, x, y]) => [rel, { x, y }]));
        let hit = 0;
        const next = items.map((item) => {
          const pos = map.get(item.rel);
          if (!pos) return item;
          hit += 1;
          return { ...item, x: pos.x, y: pos.y };
        });
        return hit ? next : null;
      },
    };

    function ConceptField() {
      const [open, setOpen] = useState(false);
      const [data, setData] = useState(null);
      const [hover, setHover] = useState('');
      const [picked, setPicked] = useState(null);
      const [scale, setScale] = useState(1);
      const [offset, setOffset] = useState({ x: 0, y: 0 });
      const [confirming, setConfirming] = useState(false);
      const [focus, setFocus] = useState(null);
      const [tip, setTip] = useState(null);
      const [reader, setReader] = useState(null);
      const [clusterView, setClusterView] = useState(null);
      const [question, setQuestion] = useState('');
      const [asking, setAsking] = useState(false);
      const [axisName, setAxisName] = useState('默认主成分');
      const animRef = useRef(null);
      const rawRef = useRef(null);
      const dragRef = useRef(null);
      const boxRef = useRef(null);
      const leaveTimer = useRef(null);
      const focusRef = useRef(null);

      const dotOf = (a, b) => {
        let sum = 0;
        for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
        return sum;
      };
      const unitOf = (v) => {
        const norm = Math.sqrt(dotOf(v, v)) || 1;
        return v.map((value) => value / norm);
      };
      const stripAxis = (v, axis) => {
        const k = dotOf(v, axis);
        return v.map((value, i) => value - k * axis[i]);
      };

      const polarOf = (data, q, axisA, axisB) => {
        const mean = data.basis?.mean ?? [];
        const rows = (data.items ?? []).filter((item) => Array.isArray(item.vec));
        const raw = rows.map((item) => {
          const centered = item.vec.map((value, i) => value - (mean[i] ?? 0));
          return { rel: item.rel, relScore: dotOf(centered, q), a: dotOf(centered, axisA), b: dotOf(centered, axisB) };
        });
        if (!raw.length) return new Map();
        const scores = raw.map((row) => row.relScore);
        const min = Math.min(...scores);
        const span = Math.max(Math.max(...scores) - min, 1e-9);
        const out = new Map();
        const balancedAngles = balanceAngles(raw);
        raw.forEach((row, index) => {
          const closeness = (row.relScore - min) / span;
          const radius = 0.08 + (1 - closeness) * 0.92;
          const angle = balancedAngles[index];
          out.set(row.rel, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
        });
        return out;
      };

      const rotateConcepts = (data, q, label) => {
        const source = data?.items?.length ? data : (rawRef.current ?? data);
        const u1 = unitOf(q);
        const mean = data.basis?.mean ?? [];
        const rows = (source.items ?? []).filter((item) => Array.isArray(item.vec));
        const centered = rows.map((item) => item.vec.map((value, i) => value - (mean[i] ?? 0)));
        const power = (vectors, ortho) => {
          let v = new Array(u1.length).fill(0).map((_, i) => (i % 2 ? 1 : -1));
          for (let iter = 0; iter < 30; iter += 1) {
            const next = new Array(u1.length).fill(0);
            for (const row of vectors) {
              let residual = row;
              for (const axis of ortho) {
                const k = dotOf(row, axis);
                residual = residual.map((value, i) => value - k * axis[i]);
              }
              const weight = residual.reduce((s, value) => s + value * value, 0);
              for (let i = 0; i < next.length; i += 1) next[i] += residual[i] * weight;
            }
            const norm = Math.sqrt(next.reduce((s, value) => s + value * value, 0)) || 1;
            v = next.map((value) => value / norm);
          }
          return v;
        };
        const axisA = power(centered, [u1]);
        const axisB = power(centered, [u1, axisA]);
        const target = polarOf(source, u1, axisA, axisB);
        const from = new Map((source.items ?? []).map((item) => [item.rel, { x: item.x ?? 0, y: item.y ?? 0 }]));
        const startedAt = performance.now();
        const duration = 1400;
        if (animRef.current) cancelAnimationFrame(animRef.current);
        setAxisName(label || '问题轴');
        setData((prev) => ({ ...(prev ?? {}), items: (source.items ?? []).map((item) => ({ ...item })) }));
        const step = (now) => {
          const t = Math.min(1, (now - startedAt) / duration);
          const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
          const arc = Math.sin(Math.PI * t) * 0.1;
          setData((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              items: (prev.items ?? []).map((item) => {
                const to = target.get(item.rel);
                if (!to) return item;
                const fromPos = from.get(item.rel) ?? { x: 0, y: 0 };
                const x = fromPos.x + (to.x - fromPos.x) * ease;
                const y = fromPos.y + (to.y - fromPos.y) * ease;
                const radius = Math.hypot(x, y);
                const angle = Math.atan2(y, x) + arc * (0.4 + radius);
                return { ...item, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
              }),
            };
          });
          if (t < 1) animRef.current = requestAnimationFrame(step);
          else planeStore.save('dsh-brain-concept-plane', label, Array.from(target, ([rel, pos]) => ({ rel, x: pos.x, y: pos.y })));
        };
        animRef.current = requestAnimationFrame(step);
      };

      const askConceptAxis = async () => {
        const text = question.trim();
        if (!text || asking || !data?.basis) return;
        setAsking(true);
        try {
          const response = await fetch('/dsh-brain/query-vec', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text }),
          });
          const payload = await response.json();
          if (!payload.ok) throw new Error(payload.error || '取向量失败');
          rotateConcepts(data, payload.vec, text.slice(0, 14));
          try {
            localStorage.setItem('dsh-brain-concept-plane', JSON.stringify({ text }));
          } catch {
            /* 存不下就算了 */
          }
        } catch (error) {
          setData((prev) => ({ ...(prev ?? {}), error: String(error?.message ?? error) }));
        } finally {
          setAsking(false);
        }
      };

      const load = async () => {
        if (fieldCache.concepts) setData(fieldCache.concepts);
        else setData({ loading: true, items: [] });
        try {
          const response = await fetch('/dsh-brain/concepts', { cache: 'no-store' });
          const payload = await response.json();
          rawRef.current = payload;
          setData({ ...payload, items: [] });
          // 上次提问换出来的面优先；没有才用服务端默认坐标
          const savedPlane = planeStore.load('dsh-brain-concept-plane');
          const applied = planeStore.apply(savedPlane, payload.items ?? []);
          if (applied) {
            setData({ ...payload, items: applied });
            setAxisName(String(savedPlane?.text || '默认主成分').slice(0, 14));
            fieldCache.concepts = { ...payload, items: applied };
          } else {
            setData(payload);
            fieldCache.concepts = payload;
          }
        } catch (error) {
          setData({ ok: false, error: String(error?.message ?? error), items: [] });
        }
      };

      const removeConcept = async () => {
        if (!picked) return;
        const target = picked;
        setPicked(null);
        try {
          const response = await fetch('/dsh-brain/explains/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ rel: target.rel }),
          });
          const raw = await response.text();
          let payload = null;
          try {
            payload = JSON.parse(raw);
          } catch {
            throw new Error('删除失败：宿主未返回结果，完全退出 DSH 再启动一次');
          }
          if (!payload.ok) throw new Error(payload.error || '删除失败');
          load();
        } catch (error) {
          setData((prev) => ({ ...(prev ?? {}), error: String(error?.message ?? error) }));
        }
      };

      useEffect(() => {
        const onOpen = () => {
          try { window.getSelection()?.removeAllRanges(); } catch { /* 忽略 */ }
          window.dispatchEvent(new Event('dsh-brain-close-explain'));
          setOpen(true);
          setPicked(null);
          focusRef.current = null;
          setFocus(null);
          setScale(1);
          setOffset({ x: 0, y: 0 });
          load();
        };
        window.addEventListener('dsh-brain-concepts', onOpen);
        return () => window.removeEventListener('dsh-brain-concepts', onOpen);
      }, []);

      useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [open]);

      useEffect(() => {
        if (!open || !boxRef.current) return undefined;
        const node = boxRef.current;
        const onWheel = (event) => {
          event.preventDefault();
          const factor = Math.exp(-event.deltaY * 0.0012);
          setScale((prev) => Math.min(4, Math.max(0.45, prev * factor)));
        };
        node.addEventListener('wheel', onWheel, { passive: false });
        return () => node.removeEventListener('wheel', onWheel);
      }, [open]);

      if (!open) return null;

      const items = data?.items ?? [];

      // 极坐标布局：先按质心居中，再按最大半径归一化，避免整体偏在一角
      const dotLayout = new Map();
      (() => {
        const raw = items.map((item) => ({ item, x: Number(item.x ?? 0), y: Number(item.y ?? 0) }));
        if (!raw.length) return;
        const cx0 = raw.reduce((s, row) => s + row.x, 0) / raw.length;
        const cy0 = raw.reduce((s, row) => s + row.y, 0) / raw.length;
        const centered = raw.map((row) => ({ ...row, x: row.x - cx0, y: row.y - cy0 }));
        const maxR = Math.max(...centered.map((row) => Math.hypot(row.x, row.y)), 1e-6);
        const positions = centered.map((row) => {
          const r = Math.hypot(row.x, row.y) / maxR;      // 0..1
          const angle = Math.atan2(row.y, row.x);
          const rr = Math.pow(r, 0.55);                    // 中心拉开一点，外圈压缩
          return {
            item: row.item,
            r,
            angle,
            side: Math.cos(angle) >= 0 ? 'right' : 'left',
            left: 50 + rr * Math.cos(angle) * 44,
            top: 50 + rr * Math.sin(angle) * 40,
          };
        });
        // 标签避让：由外向内，节点盒 + 标签盒一起占位
        const W = Math.max(520, window.innerWidth * 0.9);
        const H = Math.max(320, window.innerHeight * 0.62);
        const occupied = [];
        const allowed = new Set();
        const ordered = positions.slice().sort((a, b) => b.r - a.r);
        for (const row of ordered) {
          const label = String(row.item.title ?? '').replace(/^划词解释 · /, '');
          const px = (row.left / 100) * W;
          const py = (row.top / 100) * H;
          const dot = { x1: px - 8, y1: py - 8, x2: px + 8, y2: py + 8 };
          const overlap = (a, b) => !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
          if (occupied.some((box) => overlap(dot, box))) continue;
          occupied.push(dot);
          const width = 6 + label.length * 11;
          const labelBox = row.side === 'right'
            ? { x1: px + 10, y1: py - 9, x2: px + 10 + width, y2: py + 9 }
            : { x1: px - 10 - width, y1: py - 9, x2: px - 10, y2: py + 9 };
          if (!occupied.some((box) => overlap(labelBox, box))) {
            occupied.push(labelBox);
            allowed.add(row.item.rel);
          }
        }
        for (const row of positions) {
          dotLayout.set(row.item.rel, {
            left: row.left,
            top: row.top,
            side: row.side,
            showLabel: allowed.has(row.item.rel),
          });
        }
      })();

      const openNote = async (entry) => {
        setReader({ title: entry.title, text: '', loading: true });
        try {
          const response = await fetch('/dsh-brain/note?path=' + encodeURIComponent(entry.abs ?? entry.rel) + '&body=1', { cache: 'no-store' });
          const payload = await response.json();
          setReader({ title: payload.title || entry.title, text: payload.text ?? '', loading: false });
        } catch (error) {
          setReader({ title: entry.title, text: String(error?.message ?? error), loading: false });
        }
      };

      const enterConcept = async (item) => {
        // 联想展开期间不切换焦点：必须等它自己消失
        if (focusRef.current && focusRef.current.rel !== item.rel) return;
        if (leaveTimer.current) { clearTimeout(leaveTimer.current); leaveTimer.current = null; }
        setHover(item.rel);
        const cached = Array.isArray(item.neighbors) ? item.neighbors : null;
        focusRef.current = { rel: item.rel, items: cached ?? [], loading: !cached };
        setFocus(focusRef.current);
        if (cached && cached.length) return;
        try {
          const response = await fetch('/dsh-brain/concept/neighbors?rel=' + encodeURIComponent(item.rel), { cache: 'no-store' });
          const payload = await response.json();
          setFocus((prev) => {
            const next = prev && prev.rel === item.rel
              ? { ...prev, loading: false, items: payload.ok ? (payload.items ?? []) : [] }
              : prev;
            focusRef.current = next;
            return next;
          });
        } catch {
          setFocus((prev) => (prev && prev.rel === item.rel ? { ...prev, loading: false, items: [] } : prev));
        }
      };

      const leaveConceptSoon = () => {
        if (leaveTimer.current) clearTimeout(leaveTimer.current);
        leaveTimer.current = setTimeout(() => {
          focusRef.current = null;
          setFocus(null);
          setTip(null);
          setHover('');
        }, 620);
      };

      const detail = picked
        ? (() => {
          const width = 360;
          const x = Math.min(window.innerWidth - width - 14, Math.max(14, (picked.px ?? window.innerWidth / 2) - width / 2));
          const y = Math.min(window.innerHeight - 220, Math.max(14, (picked.py ?? window.innerHeight / 2) + 14));
          return h('div', {
            key: 'detail',
            'data-detail': '1',
            'data-concept-title': String(picked.quote ?? picked.title ?? '').replace(/^划词解释 · /, ''),
            onClick: (event) => event.stopPropagation(),
            style: {
              position: 'fixed',
              left: x + 'px',
              top: y + 'px',
              width: width + 'px',
              maxHeight: '54vh',
              overflowY: 'auto',
              padding: '12px 14px 13px',
              borderRadius: '12px',
              background: 'rgba(9,14,24,.96)',
              border: '1px solid rgba(56,189,248,.38)',
              boxShadow: '0 18px 50px rgba(2,6,23,.65), 0 0 24px rgba(56,189,248,.18)',
              display: 'flex',
              flexDirection: 'column',
              gap: '7px',
              zIndex: 2147482975,
            },
          }, [
            h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
              h('span', {
                key: 't',
                style: {
                  flex: '1 1 auto',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  lineHeight: 1.6,
                  color: '#7dd3fc',
                  background: 'rgba(14,165,233,.12)',
                  borderRadius: '8px',
                  padding: '5px 9px',
                },
              }, picked.quote ? String(picked.quote) : String(picked.title ?? '').replace(/^划词解释 · /, '')),
              h('span', {
                key: 'del',
                title: '删除这个概念',
                onClick: () => setConfirming(true),
                style: { cursor: 'pointer', display: 'inline-flex', alignItems: 'center', padding: '2px 3px' },
              }, h('svg', {
                key: 'icon',
                width: '15',
                height: '15',
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: '#ef4444',
                strokeWidth: '1.92',
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
              }, [
                h('path', { key: 'lid', d: 'M3 6h18' }),
                h('path', { key: 'body', d: 'M8 6V4h8v2' }),
                h('path', { key: 'box', d: 'M6 6l1 14h10l1-14' }),
                h('path', { key: 'l1', d: 'M10 11v6' }),
                h('path', { key: 'l2', d: 'M14 11v6' }),
              ])),
            ]),
            h('div', { key: 'c', style: { fontSize: '10.5px', color: '#64748b' } },
              picked.captured ? String(picked.captured).slice(0, 16) : ''),
            h('div', { key: 'e', style: { fontSize: '12.5px', lineHeight: 1.85, color: '#cbd5e1', whiteSpace: 'pre-wrap' } },
              picked.explanation ?? ''),
            h('span', {
              key: 'hits',
              title: '被第二大脑检索命中的次数',
              style: {
                position: 'absolute',
                right: '10px',
                bottom: '6px',
                fontSize: '9.5px',
                color: '#64748b',
                opacity: 0.7,
                pointerEvents: 'none',
              },
            }, String(picked.hits ?? 0)),
          ]);
        })()
        : null;

      return h('div', {
        'data-brain-ui': '1',
        'data-brain-concepts': '1',
        style: {
          position: 'fixed',
          inset: '0',
          zIndex: 2147482965,
          background: 'radial-gradient(circle at 50% 42%, #0b1220 0%, #070b14 62%, #04060b 100%)',
          display: 'flex',
          flexDirection: 'column',
          padding: '20px 24px 16px',
          color: '#e2e8f0',
        },
      }, [
        h('style', { key: 'kf' },
          '@keyframes cfNearby{0%{opacity:0;transform:scale(.6)}100%{opacity:1;transform:scale(1)}}'),
        h('div', { key: 'head', style: { display: 'flex', alignItems: 'baseline', gap: '12px' } }, [
          h('span', { key: 't', style: { fontSize: '14px', fontWeight: 600, letterSpacing: '.16em', color: '#7dd3fc' } }, '概念场'),
          h('span', { key: 'n', style: { fontSize: '11.5px', color: '#64748b' } },
            data?.loading ? '载入中…' : ('共 ' + items.length + ' 个概念' + (axisName ? ' · 当前面：' + axisName : ' · 还没有选面') + ' · 滚轮缩放 / 拖动平移')),
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('span', { key: 'z', style: { fontSize: '11px', color: '#475569' } }, Math.round(scale * 100) + '%'),
          h('span', { key: 'r', onClick: load, style: { fontSize: '11.5px', color: '#38bdf8', cursor: 'pointer' } }, '重新布局'),
          h('span', { key: 'x', onClick: () => setOpen(false), style: { fontSize: '11.5px', color: '#94a3b8', cursor: 'pointer' } }, '关闭'),
        ]),
        h('div', { key: 'ask', style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', marginTop: '10px' } }, [
          h('input', {
            key: 'q',
            value: question,
            placeholder: '想一个问题',
            onChange: (event) => setQuestion(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); askConceptAxis(); } },
            style: {
              flex: '0 1 620px',
              minWidth: '0',
              width: 'min(620px, 62vw)',
              padding: '6px 10px',
              borderRadius: '8px',
              border: '1px solid rgba(56,189,248,.35)',
              background: 'rgba(10,16,28,.62)',
              color: '#e0f2fe',
              fontSize: '12px',
              outline: 'none',
            },
          }),
          h('span', {
            key: 'go',
            onClick: askConceptAxis,
            style: {
              fontSize: '12px',
              fontWeight: 600,
              color: asking ? '#64748b' : '#7dd3fc',
              cursor: asking ? 'default' : 'pointer',
              padding: '2px 6px',
            },
          }, asking ? '联想中…' : '联想'),
        ]),
        data?.error ? h('div', { key: 'err', style: { marginTop: '10px', fontSize: '12.5px', color: '#fca5a5' } }, data.error) : null,
        data?.note ? h('div', { key: 'note', style: { marginTop: '10px', fontSize: '12.5px', color: '#94a3b8' } }, data.note) : null,
        h('div', {
          key: 'field',
          ref: boxRef,
          onMouseDown: (event) => {
            if (event.target.closest('[data-dot]') || event.target.closest('[data-near]')) return;
            dragRef.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
          },
          onMouseMove: (event) => {
            const drag = dragRef.current;
            if (!drag) return;
            setOffset({ x: drag.ox + (event.clientX - drag.x), y: drag.oy + (event.clientY - drag.y) });
          },
          onMouseUp: () => { dragRef.current = null; },
          onMouseLeave: () => { dragRef.current = null; },
          onClick: (event) => {
            if (event.target.closest('[data-detail]')) return;
            if (event.target.closest('[data-dot]')) return;
            if (event.target.closest('[data-near]')) return;
            setPicked(null);
            setReader(null);
          },
          style: {
            position: 'relative',
            flex: '1 1 auto',
            marginTop: '12px',
            overflow: 'hidden',
            borderRadius: '16px',
            border: '1px solid rgba(56,189,248,.10)',
            background: 'radial-gradient(circle at 50% 50%, rgba(14,165,233,.06), transparent 62%)',
            cursor: dragRef.current ? 'grabbing' : 'grab',
            userSelect: 'none',
          },
        }, [
          !axisName && !data?.loading
            ? h('div', {
              key: 'empty',
              style: {
                position: 'absolute',
                inset: '0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#94a3b8',
                fontSize: '12.5px',
                letterSpacing: '.02em',
              },
            }, '问一句，这一面由问题定义 —— 例如「注意力和记忆的关系」')
            : null,
          h('div', {
            key: 'canvas',
            style: {
              position: 'absolute',
              inset: '0',
              transform: 'translate(' + offset.x + 'px, ' + offset.y + 'px) scale(' + scale + ')',
              transformOrigin: 'center center',
              transition: dragRef.current ? 'none' : 'transform 70ms linear',
            },
          }, items.map((item) => {
            const slot = dotLayout.get(item.rel) ?? { left: 50, top: 50, side: 'right', showLabel: true };
            const left = slot.left;
            const top = slot.top;
            const showLabel = slot.showLabel || hover === item.rel || picked?.rel === item.rel;
            const isFocus = focus?.rel === item.rel;
            const dimmed = Boolean(focus) && !isFocus;
            const active = hover === item.rel || picked?.rel === item.rel;
            const neighbors = isFocus ? (focus.items ?? []) : [];
            return h('div', {
              key: item.rel,
              'data-dot': '1',
              'data-concept-title': String(item.title ?? '').replace(/^划词解释 · /, ''),
              onMouseEnter: () => enterConcept(item),
              onMouseLeave: leaveConceptSoon,
              onClick: (event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setPicked({ ...item, px: rect.left + rect.width / 2, py: rect.bottom });
              },
              style: {
                position: 'absolute',
                left: left + '%',
                top: top + '%',
                transform: 'translate(-50%, -50%)',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                cursor: 'pointer',
                opacity: dimmed ? 0.16 : 1,
                filter: dimmed ? 'blur(1.6px)' : 'none',
                transition: 'opacity 220ms ease, filter 220ms ease',
              },
            }, [
              h('svg', {
                key: 'dot',
                width: active ? '13' : '11',
                height: active ? '13' : '11',
                viewBox: '0 0 26 26',
                style: { flex: '0 0 auto', display: 'block', overflow: 'visible', transition: 'all 160ms ease' },
              }, [
                h('defs', { key: 'defs' }, [
                  h('radialGradient', { key: 'g', id: 'cfGlow' }, [
                    h('stop', { key: 's1', offset: '0%', stopColor: 'rgba(56,189,248,.95)' }),
                    h('stop', { key: 's2', offset: '38%', stopColor: 'rgba(56,189,248,.45)' }),
                    h('stop', { key: 's3', offset: '100%', stopColor: 'rgba(56,189,248,0)' }),
                  ]),
                ]),
                h('circle', { key: 'halo', cx: '13', cy: '13', r: '13', fill: 'url(#cfGlow)', opacity: active ? 1 : 0.8 }),
                h('circle', { key: 'core', cx: '13', cy: '13', r: active ? '4.2' : '3.4', fill: active ? '#e0f2fe' : '#38bdf8' }),
              ]),
              showLabel ? h('span', {
                key: 'label',
                style: {
                  ...(slot.side === 'left'
                    ? { position: 'absolute', right: '18px', top: '50%', transform: 'translateY(-50%)', textAlign: 'right' }
                    : {}),
                  fontSize: '11.5px',
                  lineHeight: 1.4,
                  color: active ? '#e0f2fe' : '#94a3b8',
                  textShadow: active ? '0 0 10px rgba(56,189,248,.85)' : '0 0 6px rgba(2,6,23,.9)',
                  whiteSpace: 'nowrap',
                  transition: 'color 160ms ease',
                },
              }, String(item.title ?? '').replace(/^划词解释 · /, '')) : null,
              isFocus && neighbors.length
                ? h('div', {
                  key: 'orbit',
                  style: {
                    position: 'absolute',
                    left: '0',
                    top: '0',
                    width: '0',
                    height: '0',
                  },
                }, neighbors.map((entry, index) => {
                  const total = neighbors.length;
                  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / Math.max(total, 1);
                  const radiusPx = 86 + (index % 2) * 16;
                  const dx = Math.cos(angle) * radiusPx;
                  const dy = Math.sin(angle) * radiusPx;
                  const isTip = tip && tip.rel === entry.rel;
                  return h('div', {
                    key: entry.rel,
                    'data-near': '1',
                    onMouseEnter: () => { if (leaveTimer.current) { clearTimeout(leaveTimer.current); leaveTimer.current = null; } setTip({ rel: entry.rel, entry, x: dx, y: dy }); },
                    onMouseLeave: () => setTip(null),
                    onClick: (event) => { event.stopPropagation(); openNote(entry); },
                    style: {
                      position: 'absolute',
                      left: dx + 'px',
                      top: dy + 'px',
                      transform: 'translate(-50%, -50%)',
                      maxWidth: '150px',
                      padding: '3px 7px',
                      borderRadius: '7px',
                      background: isTip ? 'rgba(14,165,233,.22)' : 'rgba(14,165,233,.08)',
                      border: '1px solid ' + (isTip ? 'rgba(56,189,248,.55)' : 'rgba(56,189,248,.22)'),
                      color: isTip ? '#e0f2fe' : '#7dd3fc',
                      fontSize: '10px',
                      lineHeight: 1.45,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      cursor: 'pointer',
                      animation: 'cfNearby 200ms ease both',
                      boxShadow: isTip ? '0 0 14px rgba(56,189,248,.35)' : 'none',
                    },
                  }, entry.title);
                }))
                : null,
              isFocus && tip
                ? h('div', {
                  key: 'tip',
                  style: {
                    position: 'absolute',
                    left: (tip.x + 26) + 'px',
                    top: (tip.y - 8) + 'px',
                    width: '240px',
                    padding: '9px 11px',
                    borderRadius: '10px',
                    background: 'rgba(9,14,24,.97)',
                    border: '1px solid rgba(56,189,248,.32)',
                    boxShadow: '0 16px 40px rgba(2,6,23,.7)',
                    fontSize: '11px',
                    lineHeight: 1.7,
                    color: '#cbd5e1',
                    zIndex: 2147482980,
                    pointerEvents: 'none',
                    whiteSpace: 'normal',
                  },
                }, [
                  h('div', { key: 't', style: { fontSize: '11px', color: '#7dd3fc', marginBottom: '4px' } }, tip.entry.title),
                  h('div', { key: 'x' }, tip.entry.text || '（没有摘要）'),
                  h('div', { key: 'h', style: { marginTop: '5px', fontSize: '9.5px', color: '#475569' } }, '点击打开整篇'),
                ])
                : null,
            ]);
          })),
        ]),
        detail,
        confirming && picked
          ? h('div', {
            key: 'confirm',
            style: {
              position: 'fixed',
              inset: '0',
              zIndex: 2147482985,
              background: 'rgba(2,6,23,.55)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            },
            onClick: () => setConfirming(false),
          }, [
            h('div', {
              key: 'box',
              onClick: (event) => event.stopPropagation(),
              style: {
                width: '320px',
                padding: '16px 18px',
                borderRadius: '14px',
                background: 'rgba(9,14,24,.98)',
                border: '1px solid rgba(239,68,68,.35)',
                boxShadow: '0 20px 60px rgba(2,6,23,.7)',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              },
            }, [
              h('div', { key: 't', style: { fontSize: '13px', fontWeight: 600, color: '#fecaca' } }, '删除这个概念？'),
              h('div', { key: 'q', style: { fontSize: '12px', color: '#94a3b8', lineHeight: 1.7 } },
                '「' + String(picked.title ?? '').replace(/^划词解释 · /, '') + '」会从概念场移除，文件移到回收站（可恢复）。'),
              h('div', { key: 'ops', style: { display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '2px' } }, [
                h('span', {
                  key: 'cancel',
                  onClick: () => setConfirming(false),
                  style: { cursor: 'pointer', fontSize: '12px', color: '#94a3b8', padding: '6px 10px' },
                }, '取消'),
                h('span', {
                  key: 'ok',
                  onClick: () => { setConfirming(false); removeConcept(); },
                  style: {
                    cursor: 'pointer',
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#ffffff',
                    background: '#dc2626',
                    borderRadius: '8px',
                    padding: '6px 14px',
                  },
                }, '删除'),
              ]),
            ]),
          ])
          : null,
        clusterView
          ? (() => {
            const members = clusterView.members ?? [];
            const xs = members.map((m) => m.x ?? 0);
            const ys = members.map((m) => m.y ?? 0);
            const minX = Math.min(...xs);
            const maxX = Math.max(...xs);
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            const spanX = Math.max(maxX - minX, 1e-6);
            const spanY = Math.max(maxY - minY, 1e-6);
            return h('div', {
              key: 'cluster-view',
              onClick: () => setClusterView(null),
              style: {
                position: 'fixed',
                inset: '0',
                zIndex: 2147482978,
                background: 'rgba(12,9,22,.55)',
                backdropFilter: 'blur(16px) saturate(120%)',
                WebkitBackdropFilter: 'blur(16px) saturate(120%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '32px',
              },
            }, h('div', {
              key: 'card',
              onClick: (event) => event.stopPropagation(),
              style: {
                width: 'min(860px, 86vw)',
                height: 'min(620px, 76vh)',
                borderRadius: '16px',
                background: 'rgba(44,38,68,.94)',
                border: '1px solid rgba(196,181,253,.35)',
                boxShadow: '0 30px 80px rgba(2,6,23,.6)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              },
            }, [
              h('div', {
                key: 'head',
                style: {
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: '10px',
                  padding: '12px 16px',
                  borderBottom: '1px solid rgba(196,181,253,.22)',
                },
              }, [
                h('span', { key: 't', style: { fontSize: '13px', fontWeight: 600, color: '#f1f5f9' } }, '聚类放大'),
                h('span', { key: 'd', style: { fontSize: '11px', color: '#c4b5fd' } }, clusterView.label || ''),
                h('span', { key: 'n', style: { fontSize: '11px', color: '#94a3b8' } }, members.length + ' 篇 · 点击任意点看原文'),
                h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
                h('span', {
                  key: 'x',
                  onClick: () => setClusterView(null),
                  style: { fontSize: '11.5px', color: '#94a3b8', cursor: 'pointer' },
                }, '关闭'),
              ]),
              h('div', {
                key: 'stage',
                style: { position: 'relative', flex: '1 1 auto', minHeight: '0', overflow: 'hidden' },
              }, members.map((member, index) => {
                const left = 8 + ((member.x - minX) / spanX) * 84;
                const top = 8 + ((member.y - minY) / spanY) * 84;
                return h('div', {
                  key: member.rel + '-' + index,
                  onClick: (event) => {
                    event.stopPropagation();
                    const rect = event.currentTarget.getBoundingClientRect();
                    setPicked({ ...member, px: rect.left, py: rect.bottom });
                  },
                  style: {
                    position: 'absolute',
                    left: left + '%',
                    top: top + '%',
                    transform: 'translate(-50%, -50%)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    cursor: 'pointer',
                  },
                }, [
                  h('svg', {
                    key: 'dot',
                    width: '10',
                    height: '10',
                    viewBox: '0 0 26 26',
                    style: { flex: '0 0 auto', display: 'block', overflow: 'visible' },
                  }, [
                    h('defs', { key: 'defs' }, [
                      h('radialGradient', { key: 'g', id: 'mfGlowZoom' }, [
                        h('stop', { key: 's1', offset: '0%', stopColor: 'rgba(196,181,253,.85)' }),
                        h('stop', { key: 's2', offset: '40%', stopColor: 'rgba(196,181,253,.30)' }),
                        h('stop', { key: 's3', offset: '100%', stopColor: 'rgba(196,181,253,0)' }),
                      ]),
                    ]),
                    h('circle', { key: 'halo', cx: '13', cy: '13', r: '13', fill: 'url(#mfGlowZoom)', opacity: 0.8 }),
                    h('circle', { key: 'core', cx: '13', cy: '13', r: '3.4', fill: '#ddd6fe' }),
                  ]),
                  h('span', {
                    key: 'label',
                    style: { fontSize: '11px', color: '#f1f5f9', whiteSpace: 'nowrap', textShadow: '0 0 6px rgba(2,6,23,.9)' },
                  }, String(member.title ?? '')),
                ]);
              })),
            ]));
          })()
          : null,
        reader
          ? h('div', {
            key: 'reader',
            'data-brain-note': String(reader.title ?? ''),
            onClick: (event) => event.stopPropagation(),
            style: {
              position: 'fixed',
              right: '18px',
              top: '56px',
              width: 'min(520px, 46vw)',
              maxHeight: '76vh',
              overflowY: 'auto',
              padding: '14px 16px',
              borderRadius: '14px',
              background: 'rgba(9,14,24,.98)',
              border: '1px solid rgba(56,189,248,.28)',
              boxShadow: '0 22px 60px rgba(2,6,23,.7)',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              zIndex: 2147482982,
            },
          }, [
            h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
              h('span', { key: 't', style: { flex: '1 1 auto', fontSize: '12.5px', fontWeight: 600, color: '#e0f2fe' } }, reader.title || ''),
              h('span', {
                key: 'x',
                onClick: () => setReader(null),
                style: { cursor: 'pointer', fontSize: '11px', color: '#94a3b8' },
              }, '关闭'),
            ]),
            h('div', {
              key: 'b',
              style: { fontSize: '12px', lineHeight: 1.9, color: '#cbd5e1', whiteSpace: 'pre-wrap' },
            }, reader.loading ? '读取中…' : reader.text),
          ])
          : null,
      ]);
    }

    function ConceptFieldSafe() {
      return h(BrainErrorBoundary, null, h(ConceptField));
    }

    function StickyNotes() {
      const [open, setOpen] = useState(false);
      const [notes, setNotes] = useState([]);
      const [activeId, setActiveId] = useState('');
      const [pos, setPos] = useState({ x: 120, y: 90 });
      const [busy, setBusy] = useState(false);
      const [hint, setHint] = useState('');
      const [listShut, setListShut] = useState(false);
      const [editingId, setEditingId] = useState('');
      const [titleDraft, setTitleDraft] = useState('');
      const dragRef = useRef(null);
      const saveTimer = useRef(null);
      const bodyRef = useRef('');
      const activeIdRef = useRef('');

      const active = notes.find((note) => note.id === activeId) ?? notes[0] ?? null;

      const pull = async () => {
        try {
          const response = await fetch('/dsh-brain/sticky', { cache: 'no-store' });
          const payload = await response.json();
          const list = Array.isArray(payload?.notes) ? payload.notes : [];
          setNotes(list);
          setActiveId((prev) => (prev && list.some((n) => n.id === prev) ? prev : (list[0]?.id ?? '')));
        } catch {
          /* 忽略 */
        }
      };

      const post = async (payload) => {
        try {
          const response = await fetch('/dsh-brain/sticky', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          return await response.json();
        } catch {
          return { ok: false };
        }
      };

      useEffect(() => {
        pull();
        const onKey = (event) => {
          if (event.altKey && String(event.key).toLowerCase() === 'n') {
            event.preventDefault();
            setOpen((prev) => {
              const next = !prev;
              if (next) createNoteIfEmpty();
              return next;
            });
          }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
      }, []);

      // 选中即收录：出处按「按下鼠标那一刻所在的区域」判定
      useEffect(() => {
        if (!open) return undefined;
        let region = '会话';

        const labelAt = (node) => {
          try {
            let element = node;
            if (element && element.nodeType !== 1) element = element.parentElement;
            const conceptNode = element?.closest?.('[data-concept-title]');
            if (conceptNode) {
              const name = String(conceptNode.getAttribute('data-concept-title') ?? '').trim();
              return name ? '概念场-' + name : '概念场';
            }
            const noteNode = element?.closest?.('[data-brain-note]');
            const noteTitle = noteNode ? String(noteNode.getAttribute('data-brain-note') ?? '').trim() : '';
            if (noteTitle) return '记忆-' + noteTitle.replace(/\s*·\s*/g, '-');
            if (document.querySelector('[data-brain-concepts]')) return '概念场';
            if (document.querySelector('[data-brain-note]')) return '记忆';
            const heading = document.querySelector('[data-conversation-title]');
            const title = String(heading?.textContent ?? '').trim();
            return title ? '会话-' + title : '会话';
          } catch {
            return '会话';
          }
        };

        const onDown = (event) => {
          region = labelAt(event.target);
        };

        const onUp = (event) => {
          if (event.target?.closest?.('[data-sticky]')) return;
          const locked = region;
          setTimeout(async () => {
            const selected = String(window.getSelection()?.toString() ?? '').trim();
            if (!selected || selected.length < 2) return;
            const now = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const stamp = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate())
              + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes());
            const source = [locked, stamp].filter(Boolean).join(' · ');
            const block = selected + String.fromCharCode(10) + '—— 来源：' + source + String.fromCharCode(10, 10);
            let id = activeIdRef.current;
            if (!id) {
              const created = await post({ action: 'create' });
              if (!created?.ok || !created.note) {
                setHint('便签创建失败');
                setTimeout(() => setHint(''), 1600);
                return;
              }
              id = created.note.id;
              activeIdRef.current = id;
              setNotes((prev) => [created.note, ...prev]);
              setActiveId(id);
            }
            setNotes((prev) => {
              const note = prev.find((row) => row.id === id);
              if (!note) return prev;
              const trimmed = String(note.body ?? '').replace(/\s+$/, '');
              const nextBody = trimmed ? trimmed + String.fromCharCode(10, 10) + block : block;
              bodyRef.current = nextBody;
              post({ action: 'save', id, title: note.title, body: nextBody });
              return prev.map((row) => (row.id === id ? { ...row, body: nextBody } : row));
            });
            setHint('已收录 ' + Math.min(selected.length, 999) + ' 字 · ' + locked);
            setTimeout(() => setHint(''), 1800);
          }, 30);
        };

        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('mouseup', onUp);
        return () => {
          document.removeEventListener('mousedown', onDown, true);
          document.removeEventListener('mouseup', onUp);
        };
      }, [open]);


      useEffect(() => {
        bodyRef.current = active?.body ?? '';
        activeIdRef.current = active?.id ?? '';
      }, [active?.id]);

      const persist = (id, title, body) => {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => { post({ action: 'save', id, title, body }); }, 500);
      };

      const createNoteIfEmpty = async () => {
        try {
          const response = await fetch('/dsh-brain/sticky', { cache: 'no-store' });
          const payload = await response.json();
          const list = Array.isArray(payload?.notes) ? payload.notes : [];
          if (list.length) {
            setNotes(list);
            setActiveId((prev) => (prev && list.some((n) => n.id === prev) ? prev : list[0].id));
            activeIdRef.current = list[0].id;
            return;
          }
        } catch {
          /* 忽略 */
        }
        const created = await post({ action: 'create' });
        if (created?.ok && created.note) {
          setNotes([created.note]);
          setActiveId(created.note.id);
          activeIdRef.current = created.note.id;
        }
      };

      const commitTitle = async (id) => {
        const draft = titleDraft.trim();
        setEditingId('');
        if (!id || !draft) return;
        const note = notes.find((row) => row.id === id);
        if (!note || note.title === draft) return;
        setNotes((prev) => prev.map((row) => (row.id === id ? { ...row, title: draft } : row)));
        await post({ action: 'save', id, title: draft, body: note.body ?? '' });
      };

      const createNote = async () => {
        setBusy(true);
        const payload = await post({ action: 'create' });
        setBusy(false);
        if (payload?.ok && payload.note) {
          setNotes((prev) => [payload.note, ...prev]);
          setActiveId(payload.note.id);
          bodyRef.current = '';
        }
      };

      const deleteNote = async (id) => {
        setNotes((prev) => prev.filter((note) => note.id !== id));
        await post({ action: 'delete', id });
        const rest = notes.filter((note) => note.id !== id);
        setActiveId(rest[0]?.id ?? '');
      };

      if (!open) return null;

      return h('div', {
        'data-sticky': '1',
        'data-brain-sticky': '1',
        style: {
          position: 'fixed',
          left: pos.x + 'px',
          top: pos.y + 'px',
          width: 'min(300px, 88vw)',
          height: 'min(300px, 62vh)',
          zIndex: 2147483000,
          borderRadius: '10px',
          background: 'rgba(255,253,247,.97)',
          border: '1px solid rgba(180,160,120,.45)',
          boxShadow: '0 14px 34px rgba(15,23,42,.22)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        },
      }, [
        h('div', {
          key: 'bar',
          onMouseDown: (event) => {
            if (event.target.closest('[data-sticky-btn]')) return;
            dragRef.current = { x: event.clientX, y: event.clientY, ox: pos.x, oy: pos.y };
            const move = (e) => {
              const drag = dragRef.current;
              if (!drag) return;
              setPos({
                x: Math.max(0, Math.min(window.innerWidth - 200, drag.ox + e.clientX - drag.x)),
                y: Math.max(0, Math.min(window.innerHeight - 60, drag.oy + e.clientY - drag.y)),
              });
            };
            const up = () => {
              dragRef.current = null;
              window.removeEventListener('mousemove', move);
              window.removeEventListener('mouseup', up);
            };
            window.addEventListener('mousemove', move);
            window.addEventListener('mouseup', up);
          },
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '5px 9px',
            background: 'rgba(245,237,216,.9)',
            borderBottom: '1px solid rgba(180,160,120,.35)',
            cursor: 'grab',
            userSelect: 'none',
          },
        }, [
          h('span', { key: 't', style: { fontSize: '11px', fontWeight: 600, color: '#78350f', letterSpacing: '.04em' } }, '便签'),
          h('span', { key: 'hint', style: { fontSize: '10.5px', color: '#a16207' } }, hint),
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('span', {
            key: 'new',
            'data-sticky-btn': '1',
            onClick: createNote,
            style: { fontSize: '11px', color: '#92400e', cursor: busy ? 'default' : 'pointer' },
          }, '＋ 新便签'),
          h('span', {
            key: 'close',
            'data-sticky-btn': '1',
            onClick: () => setOpen(false),
            style: { fontSize: '11px', color: '#78716c', cursor: 'pointer' },
          }, '收起'),
        ]),
        h('div', { key: 'body', style: { flex: '1 1 auto', display: 'flex', minHeight: '0', position: 'relative' } }, [
          listShut ? null : h('div', {
            key: 'list',
            style: {
              width: '100px',
              boxSizing: 'border-box',
              flex: '0 0 auto',
              borderRight: '1px solid rgba(180,160,120,.3)',
              overflowY: 'auto',
              background: '#faf4e6',
            },
          }, [
            h('div', {
              key: 'rows',
                style: { display: 'flex', flexDirection: 'column' },
              }, notes.length
                ? notes.map((note) => h('div', {
                  key: note.id,
                  onClick: () => setActiveId(note.id),
                  style: {
                    padding: '5px 7px',
                    fontSize: '10.5px',
                    color: note.id === active?.id ? '#78350f' : '#78716c',
                    background: note.id === active?.id ? 'rgba(217,119,6,.12)' : 'transparent',
                    borderBottom: '1px solid rgba(180,160,120,.16)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    cursor: 'pointer',
                  },
                }, [
                  editingId === note.id
                    ? h('input', {
                      key: 'edit',
                      autoFocus: true,
                      value: titleDraft,
                      onChange: (event) => setTitleDraft(event.target.value),
                      onClick: (event) => event.stopPropagation(),
                      onBlur: () => commitTitle(note.id),
                      onKeyDown: (event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          commitTitle(note.id);
                        }
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          setEditingId('');
                        }
                      },
                      style: {
                        flex: '1 1 auto',
                        minWidth: '0',
                        fontSize: '10.5px',
                        padding: '1px 4px',
                        border: '1px solid rgba(180,160,120,.6)',
                        borderRadius: '4px',
                        background: '#ffffff',
                        outline: 'none',
                        color: '#1c1917',
                      },
                    })
                    : h('span', {
                      key: 'n',
                      title: String(note.title || '未命名'),
                      onClick: (event) => {
                        event.stopPropagation();
                        setEditingId(note.id);
                        setTitleDraft(note.title || '未命名');
                      },
                      style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'text' },
                    }, note.title || '未命名'),
                  h('span', {
                    key: 'd',
                    'data-sticky-btn': '1',
                    onClick: (event) => { event.stopPropagation(); deleteNote(note.id); },
                    style: { color: '#b91c1c', fontSize: '11px', cursor: 'pointer' },
                  }, '×'),
                ]))
              : h('div', { key: 'e', style: { padding: '10px', fontSize: '11px', color: '#a8a29e' } }, '还没有便签')),
          ]),
          h('div', {
            key: 'fold',
            'data-sticky-btn': '1',
            onClick: () => setListShut((prev) => !prev),
            title: listShut ? '展开目录' : '收起目录',
            style: {
              position: 'absolute',
              left: listShut ? '0px' : '90px',
              top: '50%',
              transform: 'translateY(-50%)',
              width: '10px',
              height: '26px',
              boxSizing: 'border-box',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '9px',
              lineHeight: 1,
              color: '#a16207',
              background: 'rgba(245,237,216,.95)',
              borderTop: '1px solid rgba(180,160,120,.30)',
              borderBottom: '1px solid rgba(180,160,120,.30)',
              borderLeft: listShut ? '1px solid rgba(180,160,120,.30)' : 'none',
              borderRight: '1px solid rgba(180,160,120,.30)',
              borderRadius: listShut ? '0 5px 5px 0' : '5px 0 0 5px',
              cursor: 'pointer',
              userSelect: 'none',
              zIndex: 3,
            },
          }, listShut ? '>' : '<'),
          h('textarea', {
            key: 'ta',
            value: active?.body ?? '',
            placeholder: '选中页面上的文字，会自动收进来（带出处）',
            onChange: (event) => {
              const value = event.target.value;
              bodyRef.current = value;
              setNotes((prev) => prev.map((note) => (note.id === active?.id ? { ...note, body: value } : note)));
              if (active?.id) persist(active.id, active.title, value);
            },
            style: {
              flex: '1 1 auto',
              minWidth: '0',
              padding: '8px 10px',
              border: 'none',
              outline: 'none',
              resize: 'none',
              background: 'transparent',
              fontSize: '11.5px',
              lineHeight: 1.75,
              color: '#1c1917',
              fontFamily: 'inherit',
              userSelect: 'text',
            },
          }),
        ]),
      ]);
    }

    function StickyNotesSafe() {
      return h(BrainErrorBoundary, null, h(StickyNotes));
    }

    function PlanTimeline() {
      const [steps, setSteps] = useState(null);
      const [note, setNote] = useState('');

      useEffect(() => {
        const onOpen = (event) => {
          setSteps(event?.detail?.steps ?? []);
          setNote(event?.detail?.note ?? '');
        };
        window.addEventListener('dsh-brain-plan-timeline', onOpen);
        return () => window.removeEventListener('dsh-brain-plan-timeline', onOpen);
      }, []);

      useEffect(() => {
        if (!steps) return undefined;
        const onKey = (event) => { if (event.key === 'Escape') setSteps(null); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [steps]);

      if (!steps) return null;

      const pad2 = (n) => String(n).padStart(2, '0');
      const clock = (ms) => {
        const date = new Date(ms);
        return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
      };
      const dayKey = (ms) => {
        const date = new Date(ms);
        return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
      };

      const ordered = steps.slice().sort((a, b) => a.at - b.at);
      const now = Date.now();
      const first = ordered.length ? Math.min(ordered[0].at, now) : now;
      const last = ordered.length ? Math.max(ordered[ordered.length - 1].at, now + 3600000) : now + 3600000;
      const dayMs = 86400000;
      const startDay = new Date(new Date(first).getFullYear(), new Date(first).getMonth(), new Date(first).getDate()).getTime();
      const endDay = new Date(new Date(last).getFullYear(), new Date(last).getMonth(), new Date(last).getDate()).getTime();
      const days = [];
      for (let cursor = startDay; cursor <= endDay; cursor += dayMs) days.push(cursor);

      const PX_PER_DAY = 230;
      const LEFT = 90;
      const width = Math.max(900, LEFT * 2 + (days.length - 1) * PX_PER_DAY);
      const xOf = (ms) => LEFT + ((ms - startDay) / dayMs) * PX_PER_DAY;
      const AXIS_Y = 300;
      const CARD_W = 170;
      const GAP = 178;
      const LANE_H = 56;
      const BASE_OFFSET = 48;
      const layouts = [];
      const lanesBySide = { above: [], below: [] };
      ordered.forEach((step, index) => {
        const side = index % 2 === 0 ? 'above' : 'below';
        const lanes = lanesBySide[side];
        let lane = 0;
        while ((lanes[lane] ?? []).some((x) => Math.abs(x - xOf(step.at)) < GAP)) lane += 1;
        lanes[lane] = lanes[lane] ?? [];
        lanes[lane].push(xOf(step.at));
        layouts.push({ step, side, lane });
      });

      return h('div', {
        'data-brain-ui': '1',
        onClick: () => setSteps(null),
        style: {
          position: 'fixed',
          inset: '0',
          zIndex: 2147482680,
          background: 'rgba(12,16,26,.55)',
          backdropFilter: 'blur(6px)',
          WebkitBackdropFilter: 'blur(6px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '36px',
        },
      }, h('div', {
        key: 'board',
        onClick: (event) => event.stopPropagation(),
        style: {
          width: 'min(1180px, 92vw)',
          height: 'min(560px, 78vh)',
          borderRadius: '16px',
          background: '#ffffff',
          border: '1px solid rgba(15,23,42,.10)',
          boxShadow: '0 30px 80px rgba(15,23,42,.28)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: '#0f172a',
        },
      }, [
        h('div', {
          key: 'head',
          style: { display: 'flex', alignItems: 'baseline', gap: '10px', padding: '13px 18px', borderBottom: '1px solid rgba(15,23,42,.08)' },
        }, [
          h('span', { key: 't', style: { fontSize: '13px', fontWeight: 600, color: '#0f172a' } }, '规划时间轴'),
          h('span', { key: 'n', style: { fontSize: '11px', color: '#94a3b8' } }, ordered.length + ' 个行动 · 从左到右按时间推进'),
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('span', { key: 'x', onClick: () => setSteps(null), style: { fontSize: '11.5px', color: '#64748b', cursor: 'pointer' } }, '关闭'),
        ]),
        h('div', {
          key: 'stage',
          style: { flex: '1 1 auto', overflowX: 'auto', overflowY: 'hidden', padding: '0 8px' },
        }, h('div', {
          key: 'inner',
          style: { position: 'relative', width: width + 'px', height: '100%', minHeight: '540px' },
        }, [
          h('div', {
            key: 'axis',
            style: {
              position: 'absolute',
              left: (LEFT - 40) + 'px',
              right: '40px',
              top: AXIS_Y + 'px',
              height: '1.5px',
              background: 'linear-gradient(90deg, rgba(37,99,235,.55), rgba(37,99,235,.18))',
            },
          }),
          ...days.map((dayStart, index) => h('div', {
            key: 'tick-' + index,
            style: { position: 'absolute', left: xOf(dayStart) + 'px', top: (AXIS_Y - 26) + 'px', transform: 'translateX(-50%)', textAlign: 'center' },
          }, [
            h('div', { key: 'd', style: { fontSize: '10.5px', color: '#94a3b8', whiteSpace: 'nowrap' } },
              (new Date(dayStart).getMonth() + 1) + '-' + pad2(new Date(dayStart).getDate())),
            h('div', { key: 'l', style: { width: '1px', height: '26px', margin: '4px auto 0', background: 'rgba(15,23,42,.12)' } }),
          ])),
          ...layouts.map((layout, index) => {
            const step = layout.step;
            const x = xOf(step.at);
            const above = layout.side === 'above';
            const offset = BASE_OFFSET + layout.lane * LANE_H;
            return h('div', {
              key: 'step-' + index,
              style: { position: 'absolute', left: x + 'px', top: AXIS_Y + 'px', transform: 'translate(-50%, -50%)' },
            }, [
              h('div', {
                key: 'dot',
                style: {
                  width: '11px',
                  height: '11px',
                  borderRadius: '50%',
                  background: '#2563eb',
                  boxShadow: '0 0 0 4px rgba(37,99,235,.14)',
                },
              }),
              h('div', {
                key: 'stem',
                style: {
                  position: 'absolute',
                  left: '5px',
                  top: above ? 'auto' : '11px',
                  bottom: above ? '11px' : 'auto',
                  width: '1px',
                  height: (offset - 12) + 'px',
                  background: 'rgba(15,23,42,.18)',
                },
              }),
              h('div', {
                key: 'card',
                style: {
                  position: 'absolute',
                  left: '0',
                  width: CARD_W + 'px',
                  top: above ? 'auto' : offset + 'px',
                  bottom: above ? offset + 'px' : 'auto',
                  transform: 'translateX(-50%)',
                  padding: '7px 9px',
                  borderRadius: '9px',
                  background: '#f8fafc',
                  border: '1px solid rgba(15,23,42,.08)',
                  boxShadow: '0 6px 18px rgba(15,23,42,.06)',
                },
              }, [
                h('div', { key: 'when', style: { fontSize: '10.5px', color: '#2563eb', fontWeight: 600 } },
                  dayKey(step.at) === dayKey(now)
                    ? '今天 ' + clock(step.at)
                    : (new Date(step.at).getMonth() + 1) + '-' + pad2(new Date(step.at).getDate()) + ' ' + clock(step.at)),
                h('div', { key: 'what', style: { marginTop: '2px', fontSize: '12px', color: '#0f172a', lineHeight: 1.5, wordBreak: 'break-word' } }, step.action),
              ]),
            ]);
          }),
          h('div', {
            key: 'now',
            style: { position: 'absolute', left: xOf(now) + 'px', top: (AXIS_Y + 14) + 'px', transform: 'translateX(-50%)', fontSize: '10px', color: '#94a3b8' },
          }, '现在'),
          note ? h('div', { key: 'note', style: { position: 'absolute', left: '20px', bottom: '14px', fontSize: '11.5px', color: '#94a3b8' } }, note) : null,
        ])),
      ]));
    }

    function PlanTimelineSafe() {
      return h(BrainErrorBoundary, null, h(PlanTimeline));
    }

    function MemoPanel() {
      const [open, setOpen] = useState(false);
      const [items, setItems] = useState([]);
      const [draft, setDraft] = useState('');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [planning, setPlanning] = useState(false);

      const load = async () => {
        try {
          const response = await fetch('/dsh-brain/memo', { cache: 'no-store' });
          const payload = await response.json();
          if (!payload.ok) throw new Error(payload.error || '读取失败');
          setItems(payload.items ?? []);
          setError('');
        } catch (err) {
          setError(String(err?.message ?? err));
        }
      };

      const send = async (body) => {
        const response = await fetch('/dsh-brain/memo', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        const payload = await response.json();
        if (!payload.ok) throw new Error(payload.error || '保存失败');
        setItems(payload.items ?? []);
      };

      const parseDue = (input) => {
        let text = String(input ?? '').trim();
        const now = new Date();
        const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        let day = null;
        let muted = false;

        const dayWords = [
          ['今天', 0], ['明天', 1], ['后天', 2], ['大后天', 3],
        ];
        for (const [word, offset] of dayWords) {
          if (text.startsWith(word)) {
            day = new Date(base.getTime() + offset * 86400000);
            text = text.slice(word.length).trim();
            muted = true;
            break;
          }
        }
        if (!day) {
          const week = text.match(/^(?:下周|周|星期)([一二三四五六日天])\s*/);
          if (week) {
            const map = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
            const target = map[week[1]];
            const nextWeek = text.startsWith('下周');
            const today = base.getDay();
            let delta = (target - today + 7) % 7;
            if (delta === 0) delta = 7;
            if (nextWeek && delta < 7) delta += 7;
            day = new Date(base.getTime() + delta * 86400000);
            text = text.slice(week[0].length).trim();
            muted = true;
          }
        }
        if (!day) {
          const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s*/);
          if (iso) {
            day = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
            text = text.slice(iso[0].length).trim();
            muted = true;
          }
        }
        if (!day) {
          const md = text.match(/^(\d{1,2})[月\/-](\d{1,2})[日号]?\s*/);
          if (md) {
            const year = base.getFullYear();
            day = new Date(year, Number(md[1]) - 1, Number(md[2]));
            if (day.getTime() < base.getTime() - 86400000) day = new Date(year + 1, Number(md[1]) - 1, Number(md[2]));
            text = text.slice(md[0].length).trim();
            muted = true;
          }
        }
        if (!day) return { text: String(input ?? '').trim(), due: 0 };

        let hour = 9;
        let minute = 0;
        const hm = text.match(/^(\d{1,2})[:：](\d{2})\s*/) || text.match(/^(\d{1,2})点(\d{1,2})?\s*/);
        if (hm) {
          hour = Math.min(23, Number(hm[1]));
          minute = hm[2] ? Math.min(59, Number(hm[2])) : 0;
          text = text.slice(hm[0].length).trim();
        }
        const due = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute).getTime();
        return { text, due };
      };

      const formatDue = (due) => {
        if (!due) return '';
        const when = new Date(due);
        const now = new Date();
        const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        const diffDays = Math.round((startOfDay(when) - startOfDay(now)) / 86400000);
        const label = diffDays === 0 ? '今天'
          : diffDays === 1 ? '明天'
            : diffDays === 2 ? '后天'
              : (when.getMonth() + 1) + '-' + String(when.getDate()).padStart(2, '0');
        const hasTime = when.getHours() !== 9 || when.getMinutes() !== 0;
        const clock = hasTime
          ? ' ' + String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0')
          : '';
        return label + clock;
      };

      const save = async () => {
        const raw = draft.trim();
        if (!raw || busy) return;
        let parsed = parseDue(raw);
        try {
          const response = await fetch('/dsh-brain/plan/parse', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: raw }),
          });
          const payload = await response.json();
          if (payload.ok) parsed = { text: payload.text || parsed.text, due: payload.due || 0 };
        } catch {
          /* 模型不可用时退回本地解析 */
        }
        if (!parsed.text) return;
        setBusy(true);
        try {
          await send({ action: 'save', text: parsed.text, due: parsed.due });
          setDraft('');
          setError('');
        } catch (err) {
          setError(String(err?.message ?? err));
        } finally {
          setBusy(false);
        }
      };

      const remove = async (id) => {
        try {
          await send({ action: 'delete', id });
        } catch (err) {
          setError(String(err?.message ?? err));
        }
      };

      useEffect(() => {
        const onOpen = () => {
          setOpen((wasOpen) => {
            if (!wasOpen) load();
            return !wasOpen;
          });
        };
        window.addEventListener('dsh-brain-memo', onOpen);
        return () => window.removeEventListener('dsh-brain-memo', onOpen);
      }, []);

      useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [open]);

      if (!open) return null;

      const ago = (at) => {
        const minutes = Math.floor((Date.now() - Number(at ?? 0)) / 60000);
        if (minutes < 1) return '刚刚';
        if (minutes < 60) return minutes + ' 分钟前';
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return hours + ' 小时前';
        return Math.floor(hours / 24) + ' 天前';
      };

      return h('div', {
        'data-brain-ui': '1',
        style: {
          position: 'fixed',
          right: '18px',
          top: '72px',
          width: '318px',
          maxHeight: '62vh',
          zIndex: 2147482700,
          display: 'flex',
          flexDirection: 'column',
          borderRadius: '12px',
          background: '#ffffff',
          border: '1px solid rgba(15,23,42,.12)',
          boxShadow: '0 18px 48px rgba(15,23,42,.16)',
          overflow: 'hidden',
          color: '#1e293b',
        },
      }, [
        h('div', {
          key: 'head',
          style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '9px 12px', borderBottom: '1px solid rgba(15,23,42,.08)' },
        }, [
          h('span', { key: 't', style: { fontSize: '12px', fontWeight: 600, letterSpacing: '.1em', color: '#2563eb' } }, '计划'),
          h('span', { key: 'n', style: { fontSize: '10.5px', color: '#94a3b8' } }, '7 天后自动删除'),
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('span', {
            key: 'plan',
            onClick: async () => {
              setPlanning(true);
              try {
                const response = await fetch('/dsh-brain/plan/timeline', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
                const payload = await response.json();
                if (!payload.ok) throw new Error(payload.error || '规划失败');
                window.dispatchEvent(new CustomEvent('dsh-brain-plan-timeline', { detail: { steps: payload.steps ?? [], note: payload.note ?? '' } }));
              } catch (err) {
                setError(String(err?.message ?? err));
              } finally {
                setPlanning(false);
              }
            },
            style: { fontSize: '11px', color: planning ? '#94a3b8' : '#2563eb', cursor: planning ? 'default' : 'pointer' },
          }, planning ? '规划中…' : 'AI 规划'),
          h('span', { key: 'x', onClick: () => setOpen(false), style: { fontSize: '11px', color: '#64748b', cursor: 'pointer' } }, '关闭'),
        ]),
        h('div', { key: 'input', style: { padding: '8px 10px', display: 'flex', gap: '8px', alignItems: 'flex-end' } }, [
          h('textarea', {
            key: 'ta',
            value: draft,
            rows: 2,
            placeholder: '记一条，可用「明天 10:00 ……」「12-15 ……」带日期',
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                save();
              }
            },
            style: {
              flex: '1 1 auto',
              resize: 'none',
              padding: '6px 8px',
              borderRadius: '7px',
              border: '1px solid rgba(15,23,42,.15)',
              background: '#f8fafc',
              color: '#0f172a',
              fontSize: '12px',
              lineHeight: 1.6,
              outline: 'none',
            },
          }),
          h('span', {
            key: 'go',
            onClick: save,
            style: { fontSize: '11.5px', fontWeight: 600, color: busy ? '#94a3b8' : '#2563eb', cursor: busy ? 'default' : 'pointer', paddingBottom: '6px' },
          }, '存'),
        ]),
        error ? h('div', { key: 'err', style: { padding: '0 12px 8px', fontSize: '11px', color: '#fca5a5' } }, error) : null,
        h('div', {
          key: 'list',
          style: { flex: '1 1 auto', overflowY: 'auto', padding: '4px 8px 10px', display: 'flex', flexDirection: 'column', gap: '6px' },
        }, items.length
          ? items.slice().sort((a, b) => (a.due || Infinity) - (b.due || Infinity)).map((item) => h('div', {
            key: item.id,
            style: {
              padding: '7px 9px',
              borderRadius: '8px',
              background: '#f8fafc',
              border: '1px solid rgba(15,23,42,.08)',
              display: 'flex',
              gap: '8px',
              alignItems: 'flex-start',
            },
          }, [
            h('div', { key: 'body', style: { flex: '1 1 auto', minWidth: '0' } }, [
              h('div', { key: 't', style: { fontSize: '12.5px', color: '#0f172a', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, item.text),
              h('div', { key: 'a', style: { marginTop: '3px', fontSize: '10px', color: '#94a3b8', display: 'flex', gap: '8px' } }, [
                item.due
                  ? h('span', {
                    key: 'due',
                    style: { color: item.due < Date.now() ? '#dc2626' : '#2563eb' },
                  }, formatDue(item.due) + (item.due < Date.now() ? ' · 已过' : ''))
                  : null,
                h('span', { key: 'ago' }, ago(item.at)),
              ]),
            ]),
            h('span', {
              key: 'del',
              onClick: () => remove(item.id),
              style: { fontSize: '11px', color: '#94a3b8', cursor: 'pointer', flex: '0 0 auto' },
            }, '×'),
          ]))
          : h('div', { key: 'empty', style: { padding: '14px 6px', fontSize: '11.5px', color: '#94a3b8' } }, '还没有计划。要办的事写上面，7 天后自动消失。')),
      ]);
    }

    function MemoPanelSafe() {
      return h(BrainErrorBoundary, null, h(MemoPanel));
    }

    // 角标持久化：turn → [{ text, hit, kind }]
    const BRAIN_MARKS_KEY = 'dsh-brain-cite-marks';
    const readMarks = () => {
      try {
        const raw = JSON.parse(window.localStorage.getItem(BRAIN_MARKS_KEY) || '{}');
        return raw && typeof raw === 'object' ? raw : {};
      } catch {
        return {};
      }
    };
    const writeMarks = (next) => {
      try {
        window.localStorage.setItem(BRAIN_MARKS_KEY, JSON.stringify(next));
      } catch {
        /* 存不下就算了 */
      }
    };
    const markKey = (turn, text) => String(turn || '') + '|' + String(text || '').slice(0, 24);

    function CitationBadges() {
      const [inline, setInline] = useState(null);
      const batchesRef = useRef([]);
      const conceptsRef = useRef({ items: [], at: 0, name: '' });
      const searchesRef = useRef([]);
      const decoratingRef = useRef(false);

      useEffect(() => {
        let alive = true;
        const pull = async () => {
          try {
            const response = await fetch('/dsh-brain/citations', { cache: 'no-store' });
            const payload = await response.json();
            if (!alive || !payload?.ok) return;
            batchesRef.current = Array.isArray(payload.batches) ? payload.batches : [];
            searchesRef.current = Array.isArray(payload.searches) ? payload.searches : [];
            conceptsRef.current = {
              items: Array.isArray(payload.concepts) ? payload.concepts : [],
              at: Number(payload.conceptAt ?? 0),
              name: String(payload.conceptName ?? ''),
            };
          } catch {
            /* 忽略 */
          }
        };
        pull();
        const timer = setInterval(pull, 5000);
        return () => { alive = false; clearInterval(timer); };
      }, []);

      // 把模型写的 ⟦3⟧ 换成小圆角标：圆里一个 ↗，点开看那一条的出处
      useEffect(() => {
        let alive = true;

        const makeBadge = (index, concept) => {
          const span = document.createElement('span');
          span.className = 'dsh-brain-cite';
          const kind = typeof concept === 'string' ? concept : (concept ? 'c' : 'n');
          if (kind === 'c') span.setAttribute('data-concept-index', String(index));
          else if (kind === 's') span.setAttribute('data-search-index', String(index));
          else span.setAttribute('data-cite-index', String(index));
          span.textContent = '↗';
          span.title = concept ? '查看概念解释' : '查看引用出处';
          span.style.cssText = [
            'display:inline-flex', 'align-items:center', 'justify-content:center',
            'width:12px', 'height:12px', 'min-width:12px', 'min-height:12px',
            'border-radius:50%',
            concept ? 'background:#dbeafe' : 'background:#e5e9f0',
            concept ? 'color:#0369a1' : 'color:#111827',
            'font-size:9px', 'line-height:1', 'font-weight:700',
            'margin:0 2px', 'vertical-align:super', 'cursor:pointer',
            'user-select:none', 'box-shadow:none', 'border:none',
          ].join(';');
          return span;
        };

        const decorate = () => {
          if (!alive || decoratingRef.current) return;
          decoratingRef.current = true;
          try {
            const hosts = document.querySelectorAll('[data-chat-turn]');
            for (const host of hosts) {
              const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
              const targets = [];
              let node = walker.nextNode();
              while (node) {
                const value = node.nodeValue || '';
                if (value.includes('⟦') && /⟦\s*[cCsS]?\s*\d+\s*⟧/.test(value)) targets.push(node);
                node = walker.nextNode();
              }
              for (const textNode of targets) {
                const value = textNode.nodeValue || '';
                const pattern = /⟦\s*([cCsS])?\s*(\d+)\s*⟧/g;
                const fragment = document.createDocumentFragment();
                let cursor = 0;
                let match = pattern.exec(value);
                while (match) {
                  if (match.index > cursor) fragment.appendChild(document.createTextNode(value.slice(cursor, match.index)));
                  fragment.appendChild(makeBadge(Number(match[2]), match[1] ? String(match[1]).toLowerCase() : ''));
                  cursor = match.index + match[0].length;
                  match = pattern.exec(value);
                }
                if (cursor < value.length) fragment.appendChild(document.createTextNode(value.slice(cursor)));
                // 登记：哪个轮次的哪句话用了第几段（供刷新后复用）
                try {
                  const turnAttr = host.getAttribute('data-chat-turn') || '';
                  const textValue = (host.textContent || '').slice(0, 24);
                  const store = readMarks();
                  const bucket = store[turnAttr] ?? (store[turnAttr] = []);
                  for (const match of value.matchAll(/⟦\s*([cCsS])?\s*(\d+)\s*⟧/g)) {
                    const kind = match[1] ? match[1].toLowerCase() : 'n';
                    const hit = Number(match[2]);
                    if (!bucket.some((row) => row.hit === hit && row.kind === kind && row.turn === turnAttr)) {
                      bucket.push({ hit, kind, turn: turnAttr, text: textValue });
                    }
                  }
                  store[turnAttr] = bucket.slice(-20);
                  writeMarks(store);
                } catch {
                  /* 忽略 */
                }
                textNode.parentNode?.replaceChild(fragment, textNode);
              }
            }
          } catch {
            /* 忽略 */
          } finally {
            decoratingRef.current = false;
          }
        };

        const onClick = (event) => {
          const badge = event.target && event.target.closest ? event.target.closest('.dsh-brain-cite') : null;
          if (!badge) return;
          event.preventDefault();
          event.stopPropagation();
          const searchIndex = badge.getAttribute('data-search-index');
          if (searchIndex) {
            const batchS = searchesRef.current[0];
            const hitS = batchS?.hits?.[Number(searchIndex) - 1];
            if (!hitS) return;
            const rectS = badge.getBoundingClientRect();
            setInline({ kind: 'cite', hit: hitS, index: Number(searchIndex) - 1, x: rectS.left, y: rectS.bottom });
            return;
          }
          const conceptIndex = badge.getAttribute('data-concept-index');
          if (conceptIndex) {
            const store = conceptsRef.current;
            const item = (store.items ?? []).find((row) => Number(row.index) === Number(conceptIndex));
            if (!item) return;
            const rectConcept = badge.getBoundingClientRect();
            setInline({
              kind: 'concept',
              index: Number(conceptIndex),
              title: String(item.title ?? ''),
              rel: String(item.rel ?? ''),
              text: String(item.text ?? ''),
              relation: String(item.relation ?? ''),
              at: Number(store.at ?? 0),
              score: Number(item.score ?? 0),
              x: rectConcept.left,
              y: rectConcept.bottom,
            });
            return;
          }
          const index = Number(badge.getAttribute('data-cite-index') ?? '1') - 1;
          const host = badge.closest('[data-chat-turn]');
          const turn = host ? String(host.getAttribute('data-chat-turn') ?? '') : '';
          const batches = batchesRef.current;
          const batch = batches.find((row) => String(row.turn) === turn) || batches[0];
          if (!batch || !batch.hits || !batch.hits.length) return;
          const hit = batch.hits[Math.max(0, Math.min(index, batch.hits.length - 1))];
          const rect = badge.getBoundingClientRect();
          setInline({ kind: 'cite', hit, index, x: rect.left, y: rect.bottom });
        };

        const splitSentences = (text) => String(text || '').match(/[^。！？；\n]+[。！？；]?/g) || [];

        // 在宿主文本里找到某句的结尾，把角标插进去
        const insertAfterSentence = (host, sentence, badge) => {
          const tail = String(sentence || '').trim().slice(-12);
          if (tail.length < 4) return false;
          const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node) {
            const value = node.nodeValue || '';
            const at = value.lastIndexOf(tail);
            if (at >= 0) {
              const cut = at + tail.length;
              const after = node.splitText(cut);
              after.parentNode.insertBefore(badge, after);
              return true;
            }
            node = walker.nextNode();
          }
          return false;
        };

        const autoMark = async () => {
          if (!alive || autoMarking) return;
          const hosts = [...document.querySelectorAll('[data-chat-turn]')];
          if (!hosts.length) return;
          const byTurn = new Map();
          for (const host of hosts) {
            const turn = String(host.getAttribute('data-chat-turn') || '');
            if (!turn) continue;
            const text = host.textContent || '';
            const prev = byTurn.get(turn);
            if (!prev || text.length > prev.text.length) byTurn.set(turn, { host, text });
          }
          autoMarking = true;
          try {
            for (const [turn, row] of byTurn) {
              const host = row.host;
              if (host.getAttribute('data-brain-automarked') === turn) continue;
              if (host.querySelector('.dsh-brain-cite')) continue;
              if (row.text.includes('⟦')) continue;
              if (row.text.trim().length < 40) continue;
              const batch = batchesRef.current.find((b) => String(b.turn) === turn);
              if (!batch || !Array.isArray(batch.hits) || !batch.hits.length) continue;
              const snippets = batch.hits.map((hit, i) => ({ index: i + 1, title: hit.title, text: hit.snippet }));
              host.setAttribute('data-brain-automarked', turn);
              const response = await fetch('/dsh-brain/cite', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ answer: row.text.slice(0, 8000), snippets }),
              });
              const payload = await response.json().catch(() => null);
              const marks = Array.isArray(payload?.marks) ? payload.marks : [];
              if (!marks.length) continue;
              const sentences = splitSentences(row.text);
              const store = readMarks();
              for (const mark of marks) {
                const sentence = sentences[Number(mark.sentenceIndex) || 0];
                if (!sentence) continue;
                const badge = (() => {
                  const span = document.createElement('span');
                  span.className = 'dsh-brain-cite';
                  span.setAttribute('data-cite-index', String(mark.hitIndex));
                  span.textContent = '↗';
                  span.title = '查看引用出处';
                  span.style.cssText = ['display:inline-flex','align-items:center','justify-content:center','width:12px','height:12px','min-width:12px','min-height:12px','border-radius:50%','background:#e5e9f0','color:#111827','font-size:9px','line-height:1','font-weight:700','margin:0 2px','vertical-align:super','cursor:pointer','user-select:none'].join(';');
                  return span;
                })();
                if (!insertAfterSentence(host, sentence, badge)) continue;
                const bucket = store[turn] ?? (store[turn] = []);
                bucket.push({ hit: Number(mark.hitIndex), kind: 'n', turn, text: String(sentence).slice(0, 24), auto: true });
              }
              writeMarks(store);
            }
          } catch {
            /* 补标失败不影响阅读 */
          } finally {
            autoMarking = false;
          }
        };

        let autoMarking = false;
        decorate();
        autoMark();
        // DOM 一变就补标（消息重渲染、滚动、切换会话都会触发）
        let debounce = null;
        const schedule = () => {
          if (debounce) return;
          debounce = setTimeout(() => {
            debounce = null;
            decorate();
            autoMark();
          }, 120);
        };
        const observer = new MutationObserver(schedule);
        observer.observe(document.body, { childList: true, subtree: true });
        // 兜底：某些框架用 canvas/影子节点，观察不到时每秒扫一次
        const timer = setInterval(decorate, 3000);
        const onDocDown = (event) => {
          if (!event.target?.closest) return;
          if (event.target.closest('[data-brain-cite-card]')) return;
          setInline(null);
        };
        document.addEventListener('mousedown', onDocDown, true);
        document.addEventListener('click', onClick, true);
        return () => {
          alive = false;
          clearInterval(timer);
          document.removeEventListener('click', onClick, true);
          document.removeEventListener('mousedown', onDocDown, true);
        };
      }, []);

      if (!inline) return null;

      const fmt = (ms) => {
        if (!ms) return '';
        const d = new Date(ms);
        const pad = (n) => String(n).padStart(2, '0');
        return (d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
      };

      return h('div', { style: { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: 2147482640 } }, h('div', {
        key: 'card',
        'data-brain-cite-card': '1',
        onClick: (event) => event.stopPropagation(),
        style: {
          position: 'absolute',
          left: Math.min(window.innerWidth - 320, Math.max(12, inline.x - 30)) + 'px',
          top: Math.min(window.innerHeight - 200, Math.max(12, inline.y + 8)) + 'px',
          width: '300px',
          padding: '9px 11px',
          borderRadius: '10px',
          background: '#ffffff',
          border: '1px solid rgba(15,23,42,.12)',
          boxShadow: '0 14px 36px rgba(15,23,42,.18)',
          pointerEvents: 'auto',
          cursor: 'pointer',
          display: 'flex',
          flexDirection: 'column',
          gap: '5px',
        },
      }, [
        h('div', { key: 't', style: { display: 'flex', gap: '6px', alignItems: 'baseline' } }, [
          h('span', { key: 'i', style: { fontSize: '9px', color: '#0284c7' } },
            inline.kind === 'concept' ? '概念 ' + inline.index : '[' + (inline.index + 1) + ']'),
          h('span', { key: 'n', style: { flex: '1 1 auto', fontSize: '11.5px', fontWeight: 600, color: '#0f172a' } },
            inline.kind === 'concept' ? (inline.title || '概念解释') : inline.hit.title),
          h('span', { key: 'd', style: { fontSize: '9.5px', color: '#94a3b8' } },
            inline.kind === 'concept' ? '' : fmt(inline.hit.at)),
        ]),
        h('div', {
          key: 'more',
          onClick: async (event) => {
            event.stopPropagation();
            try {
              const res = await fetch('/dsh-brain/note?path=' + encodeURIComponent(inline.kind === 'concept' ? inline.rel : inline.hit.rel) + '&body=1', { cache: 'no-store' });
              const data = await res.json();
              setInline((prev) => (prev ? { ...prev, full: String(data.text ?? '').slice(0, 1200) } : prev));
            } catch {
              /* 忽略 */
            }
          },
          style: { fontSize: '10px', color: '#0369a1', cursor: 'pointer', alignSelf: 'flex-start' },
        }, inline.full ? '已展开全文，点卡片关闭' : '查看全文'),
        h('div', { key: 's', style: { fontSize: '10.5px', lineHeight: 1.6, color: '#334155', maxHeight: '220px', overflowY: 'auto', whiteSpace: 'pre-wrap' } },
          inline.full || (inline.kind === 'concept' ? (inline.relation || inline.text) : inline.hit.snippet) || ''),
      ]));
    }

    function CitationBadgesSafe() {
      return h(BrainErrorBoundary, null, h(CitationBadges));
    }

    // 品牌 LOGO 内联进 bundle：避免路由未升级时图片裂开
    const BRAND_LOGO_DATA = 'data:image/png;base64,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'

    // 会话页右下角的品牌徽标：白底圆环 + 灵感向量 LOGO，可拖动并记住位置
    function BrandBadge() {
      const KEY = 'dsh-brain-logo-pos';
      const SIZE = 48;
      const [pos, setPos] = useState(() => {
        const clamp = (value, max) => Math.max(8, Math.min(Math.max(8, max), value));
        try {
          const saved = JSON.parse(window.localStorage.getItem(KEY) || 'null');
          if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
            // 窗口变小或屏幕换了，旧坐标可能落在视口外：拉回可见区域
            return {
              x: clamp(saved.x, window.innerWidth - SIZE - 8),
              y: clamp(saved.y, window.innerHeight - SIZE - 8),
            };
          }
        } catch {
          /* 忽略 */
        }
        return { x: Math.round(window.innerWidth - SIZE - 20), y: Math.round(window.innerHeight * 0.58) };
      });

      useEffect(() => {
        const onResize = () => {
          setPos((prev) => ({
            x: Math.max(8, Math.min(window.innerWidth - SIZE - 8, prev.x)),
            y: Math.max(8, Math.min(window.innerHeight - SIZE - 8, prev.y)),
          }));
        };
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
      }, []);
      const [dragging, setDragging] = useState(false);
      const dragRef = useRef(null);
      const [hover, setHover] = useState(false);
      const [phase, setPhase] = useState('idle');
      const [captureText, setCaptureText] = useState('');
      const [captureTitle, setCaptureTitle] = useState('');
      const [captureNote, setCaptureNote] = useState('');
      const [captureBusy, setCaptureBusy] = useState(false);
      const movedRef = useRef(false);
      const textRef = useRef(null);

      const openCapture = async () => {
        if (phase === 'intro' || phase === 'saving') return;
        setPhase('intro');
        setCaptureNote('');
        setCaptureTitle('');
        setCaptureText('');
        let clip = '';
        try {
          clip = String((await navigator.clipboard.readText()) ?? '');
        } catch {
          setCaptureNote('无法读取剪贴板（需要授权），请手动粘贴');
        }
        // 先看一会儿「正在添加记忆」动画，再切到输入窗
        await new Promise((resolve) => setTimeout(resolve, 900));
        setCaptureText(clip);
        setPhase('form');
        setTimeout(() => textRef.current?.focus(), 50);
      };

      const saveCapture = async () => {
        const content = captureText.trim();
        if (!content || captureBusy) return;
        setCaptureBusy(true);
        setCaptureNote('');
        setPhase('saving');
        const startedAt = Date.now();
        try {
          const response = await fetch('/dsh-brain/capture', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              title: captureTitle.trim() || content.split(/\n/)[0].replace(/[#>*`]/g, '').trim().slice(0, 30) || '剪贴记忆',
              content,
              tags: [],
            }),
          });
          const payload = await response.json().catch(() => null);
          if (!payload?.ok) throw new Error(payload?.error || '写入失败');
          // 至少停留 1.4 秒，让进度条走完
          const wait = Math.max(0, 1400 - (Date.now() - startedAt));
          if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
          window.dispatchEvent(new Event('dsh-brain-captured'));
          setPhase('idle');
          setCaptureText('');
          setCaptureTitle('');
        } catch (error) {
          setCaptureNote(String(error?.message ?? '写入失败'));
          setPhase('form');
        } finally {
          setCaptureBusy(false);
        }
      };

      useEffect(() => {
        const onMove = (event) => {
          const d = dragRef.current;
          if (!d) return;
          const dx = event.clientX - d.sx;
          const dy = event.clientY - d.sy;
          if (Math.abs(dx) + Math.abs(dy) > 3) { d.moved = true; movedRef.current = true; }
          const x = Math.max(8, Math.min(window.innerWidth - SIZE - 8, d.ox + dx));
          const y = Math.max(8, Math.min(window.innerHeight - SIZE - 8, d.oy + dy));
          setPos({ x, y });
        };
        const onUp = () => {
          if (!dragRef.current) return;
          dragRef.current = null;
          setDragging(false);
          setPos((prev) => {
            try {
              window.localStorage.setItem(KEY, JSON.stringify(prev));
            } catch {
              /* 忽略 */
            }
            return prev;
          });
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        return () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
        };
      }, []);

      const onDown = (event) => {
        event.preventDefault();
        dragRef.current = { sx: event.clientX, sy: event.clientY, ox: pos.x, oy: pos.y, moved: false };
        setDragging(true);
      };

      const badge = h('div', {
        'data-brain-brand': '1',
        onPointerDown: onDown,
        onClick: () => {
          if (movedRef.current) { movedRef.current = false; return; }
          openCapture();
        },
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        title: '灵感向量',
        style: {
          position: 'fixed',
          left: pos.x + 'px',
          top: pos.y + 'px',
          width: SIZE + 'px',
          height: SIZE + 'px',
          padding: '0',
          margin: '0',
          border: 'none',
          background: 'transparent',
          lineHeight: '0',
          cursor: dragging ? 'grabbing' : 'grab',
          userSelect: 'none',
          touchAction: 'none',
          zIndex: 2147482500,
          transition: dragging ? 'none' : 'transform 220ms ease',
          transform: hover && !dragging ? 'scale(1.03)' : 'none',
          transformOrigin: 'center',
        },
      }, h('svg', {
        key: 'mark',
        width: SIZE,
        height: SIZE,
        viewBox: '0 0 48 48',
        style: {
          display: 'block',
          overflow: 'visible',

        },
      }, [
        // 无填充：圆内透明，只留一圈细环
        // LOGO 的对角线正好等于直径，两个端点自然与圆相切（不再裁剪，切点不会被切平）
        h('image', {
          key: 'art',
          href: BRAND_LOGO_DATA,
          x: 24 - 16.65 + 0.70,
          y: 24 - 16.65 - 0.70,
          width: 33.3,
          height: 33.3,
          preserveAspectRatio: 'xMidYMid meet',
        }),
        // 圆环最后画，压在 LOGO 之上
        h('circle', {
          key: 'ring',
          cx: 24,
          cy: 24,
          r: 23.3,
          fill: 'none',
          stroke: 'rgba(15,23,42,.16)',
          strokeWidth: 1,
          // 影子跟着这一圈细线走，才会是"空心环"的感觉
          style: {
            filter: dragging
              ? 'drop-shadow(0 4px 10px rgba(15,23,42,.14))'
              : 'drop-shadow(0 1px 3px rgba(15,23,42,.10))',
          },
        }),
      ]));

      const formCard = phase === 'form' ? h('div', {
        key: 'capture-form',
        onClick: (event) => event.stopPropagation(),
        style: {
          width: 'min(560px, 92vw)', maxHeight: '80vh',
          background: '#fff', borderRadius: '14px',
          boxShadow: '0 20px 60px rgba(15,23,42,.28)',
          padding: '18px 18px 14px', display: 'flex', flexDirection: 'column', gap: '10px',
          color: '#0f172a', fontSize: '14px',
        },
      }, [
        h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } }, [
          h('div', { key: 't', style: { fontSize: '15px', fontWeight: 700 } }, '添加记忆'),
          h('button', {
            key: 'x',
            onClick: () => setPhase('idle'),
            style: {
              border: 'none', background: 'transparent', cursor: 'pointer',
              fontSize: '18px', lineHeight: 1, color: '#64748b', padding: '0 4px',
            },
          }, '×'),
        ]),
        h('input', {
          key: 'title',
          value: captureTitle,
          onChange: (event) => setCaptureTitle(event.target.value),
          placeholder: '标题（留空则取正文第一行）',
          style: {
            border: '1px solid rgba(148,163,184,.45)', borderRadius: '8px',
            padding: '8px 10px', fontSize: '13px', outline: 'none',
          },
        }),
        h('textarea', {
          key: 'body',
          ref: textRef,
          value: captureText,
          onChange: (event) => setCaptureText(event.target.value),
          placeholder: '正文（已自动贴入剪贴板内容，可编辑）',
          rows: 12,
          style: {
            border: '1px solid rgba(148,163,184,.45)', borderRadius: '8px',
            padding: '10px', fontSize: '13px', lineHeight: 1.6,
            resize: 'vertical', minHeight: '180px', outline: 'none',
            fontFamily: 'inherit', whiteSpace: 'pre-wrap',
          },
        }),
        h('div', { key: 'foot', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } }, [
          h('span', { key: 'note', style: { fontSize: '12px', color: '#64748b', minHeight: '16px' } }, captureNote),
          h('div', { key: 'btns', style: { display: 'flex', gap: '8px' } }, [
            h('button', {
              key: 'cancel',
              onClick: () => setPhase('idle'),
              style: {
                border: '1px solid rgba(148,163,184,.45)', borderRadius: '8px',
                background: '#fff', color: '#334155', padding: '7px 14px',
                fontSize: '13px', cursor: 'pointer',
              },
            }, '取消'),
            h('button', {
              key: 'save',
              onClick: saveCapture,
              disabled: captureBusy || !captureText.trim(),
              style: {
                border: 'none', borderRadius: '8px', background: captureBusy ? '#94a3b8' : '#2563eb',
                color: '#fff', padding: '7px 16px', fontSize: '13px',
                cursor: captureBusy ? 'default' : 'pointer',
              },
            }, captureBusy ? '写入中…' : '保存'),
          ]),
        ]),
      ]) : null;

      // 全屏毛玻璃：与「确认录入」同款 = 14px 模糊 + 中央大脑；表单阶段收成 3px
      const frosted = phase === 'intro' || phase === 'saving';
      const overlay = phase === 'idle' ? null : h('div', {
        key: 'capture-overlay',
        onClick: () => { if (phase === 'form') setPhase('idle'); },
        style: {
          ...BACKDROP,
          zIndex: 2147483100,
          background: frosted ? 'rgba(0, 0, 0, 0.28)' : 'rgba(0, 0, 0, 0.42)',
          backdropFilter: 'blur(' + (frosted ? 14 : 3) + 'px)',
          WebkitBackdropFilter: 'blur(' + (frosted ? 14 : 3) + 'px)',
          transition: 'backdrop-filter 720ms ease, -webkit-backdrop-filter 720ms ease, background 720ms ease',
        },
      }, [
        h('style', { key: 'kf' }, '@keyframes dshCaptureFill{from{width:4%}to{width:100%}}'),
        frosted ? h('div', {
          key: 'brain',
          style: {
            position: 'fixed', left: '50%', top: '50%',
            transform: 'translate(-50%, -50%)',
            opacity: phase === 'intro' ? 1 : 0.96,
            transition: 'opacity 620ms ease 120ms, transform 900ms ease',
            pointerEvents: 'none',
            zIndex: 1,
          },
        }, h(BrainGlyph, { size: 220 })) : null,
        phase === 'saving' ? h('div', {
          key: 'progress',
          style: {
            position: 'fixed', left: '50%', top: 'calc(50% + 150px)', transform: 'translateX(-50%)',
            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px',
            pointerEvents: 'none', zIndex: 2, color: 'var(--dsw-alias-label-primary)',
          },
        }, [
          h('div', { key: 'label', style: { fontSize: '13px', fontWeight: 600, letterSpacing: '.04em' } }, '正在添加记忆'),
          h('div', { key: 'bar', style: { width: '200px', height: '4px', borderRadius: '999px', background: 'rgba(148,163,184,.28)', overflow: 'hidden' } }, [
            h('div', { key: 'fill', style: { height: '100%', width: '4%', borderRadius: '999px', background: 'linear-gradient(90deg,#2563eb,#38bdf8)', animation: 'dshCaptureFill 1400ms linear forwards' } }),
          ]),
        ]) : null,
        formCard,
      ]);

      return h(React.Fragment, null, [badge, overlay]);
    }

    function BrandBadgeSafe() {
      return h(BrainErrorBoundary, null, h(BrandBadge));
    }

    function SyncAlert() {
      const [health, setHealth] = useState(null);
      const [openHint, setOpenHint] = useState(false);

      useEffect(() => {
        let alive = true;
        const check = async () => {
          try {
            const response = await fetch('/dsh-brain/sync-health', { cache: 'no-store' });
            const payload = await response.json();
            if (alive) setHealth(payload);
          } catch {
            /* 宿主没起来时静默 */
          }
        };
        check();
        const timer = setInterval(check, 60 * 1000);
        return () => { alive = false; clearInterval(timer); };
      }, []);

      if (!health || health.healthy) return null;

      const days = Number(health.days ?? 0);
      const when = health.lastRun
        ? (() => { const d = new Date(health.lastRun); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; })()
        : '从未成功';
      const reason = health.exitCode ? '同步失败（exit ' + health.exitCode + '）'
        : (days >= 2 ? '同步已停 ' + days + ' 天' : '同步异常');

      return h('div', {
        'data-brain-ui': '1',
        style: { position: 'fixed', right: '14px', bottom: '42px', zIndex: 2147482650 },
      }, [
        h('div', {
          key: 'dot',
          onMouseEnter: () => setOpenHint(true),
          onMouseLeave: () => setOpenHint(false),
          onClick: () => setOpenHint((prev) => !prev),
          title: reason,
          style: {
            width: '14px',
            height: '14px',
            minWidth: '14px',
            minHeight: '14px',
            flex: '0 0 auto',
            boxSizing: 'border-box',
            borderRadius: '9999px',
            border: '1.5px solid #f59e0b',
            background: 'rgba(245,158,11,.18)',
            boxShadow: '0 0 0 3px rgba(245,158,11,.16)',
            cursor: 'pointer',
            animation: 'dshBrainPulse 1.6s ease-in-out infinite',
          },
        }),
        openHint
          ? h('div', {
            key: 'hint',
            style: {
              position: 'absolute',
              right: '22px',
              bottom: '0',
              width: 'max-content',
              maxWidth: '280px',
              padding: '7px 10px',
              borderRadius: '8px',
              background: 'rgba(16,22,36,.97)',
              border: '1px solid rgba(245,158,11,.4)',
              color: '#fde68a',
              fontSize: '11.5px',
              lineHeight: 1.6,
              boxShadow: '0 10px 26px rgba(2,6,23,.4)',
            },
          }, [
            h('div', { key: 'r', style: { fontWeight: 600 } }, '微信读书同步异常'),
            h('div', { key: 'd', style: { color: '#cbd5e1' } }, reason + ' · 最后 ' + when),
          ])
          : null,
      ]);
    }

    function SyncAlertSafe() {
      return h(BrainErrorBoundary, null, h(SyncAlert));
    }

    function ProfilePanelSafe() {
      return h(BrainErrorBoundary, null, h(ProfilePanel));
    }

    function MemoryField() {
      const [open, setOpen] = useState(false);
      const [raw, setRaw] = useState(null);
      const [coords, setCoords] = useState([]);
      const [plane, setPlane] = useState(null);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [question, setQuestion] = useState('');
      const [asking, setAsking] = useState(false);
      const [axisName, setAxisName] = useState('默认主成分');
      const [hover, setHover] = useState('');
      const [picked, setPicked] = useState(null);
      const [reader, setReader] = useState(null);
      const [scale, setScale] = useState(1);
      const [offset, setOffset] = useState({ x: 0, y: 0 });
      const dragRef = useRef(null);
      const boxRef = useRef(null);
      const animRef = useRef(null);
      const planeRef = useRef(null);
      const coordsRef = useRef([]);

      const dot = (a, b) => {
        let sum = 0;
        for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
        return sum;
      };
      const normalize = (v) => {
        const norm = Math.sqrt(dot(v, v)) || 1;
        return v.map((value) => value / norm);
      };
      const subtractAlong = (v, axis) => {
        const k = dot(v, axis);
        return v.map((value, i) => value - k * axis[i]);
      };

      const project = (data, u1, u2) => {
        const mean = data.basis?.mean ?? new Array(data.items[0]?.vec?.length ?? 0).fill(0);
        const rows = data.items.filter((item) => Array.isArray(item.vec));
        const xs = [];
        const ys = [];
        for (const item of rows) {
          const centered = item.vec.map((value, i) => value - (mean[i] ?? 0));
          xs.push(dot(centered, u1));
          ys.push(dot(centered, u2));
        }
        const maxX = Math.max(...xs.map(Math.abs), 1e-9);
        const maxY = Math.max(...ys.map(Math.abs), 1e-9);
        return rows.map((item, index) => ({
          rel: item.rel,
          title: item.title,
          x: xs[index] / maxX,
          y: ys[index] / maxY,
        }));
      };

      const localBasis = (data) => {
        const rows = data.items.filter((item) => Array.isArray(item.vec));
        const dim = rows[0]?.vec.length ?? 0;
        if (!rows.length || !dim) return null;
        const mean = new Array(dim).fill(0);
        for (const item of rows) for (let i = 0; i < dim; i += 1) mean[i] += item.vec[i] / rows.length;
        const centered = rows.map((item) => item.vec.map((value, i) => value - mean[i]));
        const power = (matrix) => {
          let v = new Array(dim).fill(0).map((_, i) => (i % 2 ? 1 : -1));
          for (let iter = 0; iter < 40; iter += 1) {
            const next = new Array(dim).fill(0);
            for (const row of centered) {
              const k = row.reduce((s, value, i) => s + value * v[i], 0);
              for (let i = 0; i < dim; i += 1) next[i] += row[i] * k;
            }
            const norm = Math.sqrt(next.reduce((s, value) => s + value * value, 0)) || 1;
            v = next.map((value) => value / norm);
          }
          return v;
        };
        const v1 = power(centered);
        const residual = centered.map((row) => {
          const k = row.reduce((s, value, i) => s + value * v1[i], 0);
          return row.map((value, i) => value - k * v1[i]);
        });
        let v2 = new Array(dim).fill(0).map((_, i) => (i % 2 ? -1 : 1));
        for (let iter = 0; iter < 40; iter += 1) {
          const next = new Array(dim).fill(0);
          for (const row of residual) {
            const k = row.reduce((s, value, i) => s + value * v2[i], 0);
            for (let i = 0; i < dim; i += 1) next[i] += row[i] * k;
          }
          const norm = Math.sqrt(next.reduce((s, value) => s + value * value, 0)) || 1;
          v2 = next.map((value) => value / norm);
        }
        return { mean, v1, v2 };
      };

      const applyPlane = (data, u1, u2) => {
        planeRef.current = { u1, u2 };
        setPlane({ u1, u2 });
        const next = project(data, u1, u2);
        coordsRef.current = next;
        setCoords(next);
      };

      const load = async () => {
        if (fieldCache.memory) {
          setRaw(fieldCache.memory.raw);
          coordsRef.current = fieldCache.memory.coords;
          setCoords(fieldCache.memory.coords);
          setAxisName(fieldCache.memory.axis);
          setLoading(false);
        } else {
          setLoading(true);
        }
        setError('');
        try {
          const response = await fetch('/dsh-brain/memory-field', { cache: 'no-store' });
          const payload = await response.json();
          if (!payload.ok) throw new Error(payload.error || '投影失败');
          const basis = payload.basis ?? localBasis(payload);
          if (!basis) throw new Error('还没有可投影的记忆');
          const enriched = { ...payload, basis };
          setRaw(enriched);
          // 没有默认面：先空着，等上次的面或新问题
          coordsRef.current = [];
          setCoords([]);
          setAxisName('');
          // 上次提问换出来的面优先；没有才用服务端默认坐标
          const savedPlane = planeStore.load('dsh-brain-memory-plane');
          const applied = planeStore.apply(savedPlane, enriched.items ?? []);
          let restored = false;
          if (applied) {
            coordsRef.current = applied.map((item) => ({ rel: item.rel, x: item.x, y: item.y, title: item.title }));
            setCoords(coordsRef.current);
            setAxisName(String(savedPlane?.text || '默认主成分').slice(0, 14));
            fieldCache.memory = { raw: enriched, coords: coordsRef.current, axis: String(savedPlane?.text || '默认主成分').slice(0, 14) };
            restored = true;
          }
          if (!restored) {
            // 没有上次那一面：用服务端持久化的默认坐标，不随机换方向
            const base = enriched.items
              .filter((item) => Number.isFinite(Number(item.x)) && Number.isFinite(Number(item.y)))
              .map((item) => ({ rel: item.rel, x: Number(item.x), y: Number(item.y), title: item.title }));
            coordsRef.current = base;
            setCoords(base);
            setAxisName('默认主成分');
            fieldCache.memory = { raw: enriched, coords: base, axis: '默认主成分' };
          }
        } catch (err) {
          setError(String(err?.message ?? err));
        } finally {
          setLoading(false);
        }
      };

      // 极坐标面：越像问题越靠中心；角度 = 残差平面里的方向
      const projectPolar = (data, q, axisA, axisB) => {
        const mean = data.basis.mean;
        const rows = data.items.filter((item) => Array.isArray(item.vec));
        const raw = rows.map((item) => {
          const centered = item.vec.map((value, i) => value - (mean[i] ?? 0));
          return { item, rel: dot(centered, q), a: dot(centered, axisA), b: dot(centered, axisB) };
        });
        if (!raw.length) return [];
        const rels = raw.map((row) => row.rel);
        const minRel = Math.min(...rels);
        const maxRel = Math.max(...rels);
        const span = Math.max(maxRel - minRel, 1e-9);
        const angles = balanceAngles(raw);
        return raw.map((row, index) => {
          // 越相关 → 半径越小（中心 = 最贴近问题）
          const closeness = (row.rel - minRel) / span;
          const radius = 0.08 + (1 - closeness) * 0.92;
          return {
            rel: row.item.rel,
            title: row.item.title,
            x: Math.cos(angles[index]) * radius,
            y: Math.sin(angles[index]) * radius,
          };
        });
      };

      // 转面：先算目标坐标，再在屏幕空间缓动（省掉逐帧 1024 维点积）
      const rotateTo = (data, q, label) => {
        const u1 = normalize(q);
        const mean = data.basis.mean;
        const rows = data.items.filter((item) => Array.isArray(item.vec));
        const centeredRows = rows.map((item) => item.vec.map((value, i) => value - (mean[i] ?? 0)));

        const powerDirection = (vectors, ortho) => {
          let v = new Array(u1.length).fill(0).map((_, i) => (i % 2 ? 1 : -1));
          for (let iter = 0; iter < 30; iter += 1) {
            const next = new Array(u1.length).fill(0);
            for (const row of vectors) {
              let residual = row;
              for (const axis of ortho) {
                const k = dot(row, axis);
                residual = residual.map((value, i) => value - k * axis[i]);
              }
              const weight = residual.reduce((s, value) => s + value * value, 0);
              for (let i = 0; i < next.length; i += 1) next[i] += residual[i] * weight;
            }
            const norm = Math.sqrt(next.reduce((s, value) => s + value * value, 0)) || 1;
            v = next.map((value) => value / norm);
          }
          return v;
        };

        const axisA = powerDirection(centeredRows, [u1]);
        const axisB = powerDirection(centeredRows, [u1, axisA]);

        const target = projectPolar(data, u1, axisA, axisB);
        const from = coordsRef.current ?? [];
        const fromMap = new Map(from.map((row) => [row.rel, row]));
        const startedAt = performance.now();
        const duration = 1400;
        if (animRef.current) cancelAnimationFrame(animRef.current);
        setAxisName(label || '问题轴');

        const step = (now) => {
          const t = Math.min(1, (now - startedAt) / duration);
          const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
          const arc = Math.sin(Math.PI * t) * 0.10;
          const next = target.map((row) => {
            const prev = fromMap.get(row.rel) ?? { x: 0, y: 0 };
            const x = prev.x + (row.x - prev.x) * ease;
            const y = prev.y + (row.y - prev.y) * ease;
            const radius = Math.hypot(x, y);
            const angle = Math.atan2(y, x) + arc * (0.4 + radius);
            return { ...row, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
          });
          coordsRef.current = next;
          setCoords(next);
          if (t < 1) animRef.current = requestAnimationFrame(step);
          else {
            planeStore.save('dsh-brain-memory-plane', label, target);
            fieldCache.memory = { raw: data, coords: next, axis: label || '问题轴' };
          }
        };
        animRef.current = requestAnimationFrame(step);
      };

      const askAxis = async () => {
        const text = question.trim();
        if (!text || asking || !raw) return;
        setAsking(true);
        setError('');
        try {
          const response = await fetch('/dsh-brain/query-vec', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text }),
          });
          const payload = await response.json();
          if (!payload.ok) throw new Error(payload.error || '取向量失败');
          rotateTo(raw, payload.vec, text.slice(0, 14));
          try {
            localStorage.setItem('dsh-brain-memory-plane', JSON.stringify({ text }));
          } catch {
            /* 存不下就算了 */
          }
        } catch (err) {
          setError(String(err?.message ?? err));
        } finally {
          setAsking(false);
        }
      };

      useEffect(() => {
        const onOpen = () => {
          setOpen((wasOpen) => {
            if (wasOpen) return false;
            setPicked(null);
            setScale(1);
            setOffset({ x: 0, y: 0 });
            load();
            return true;
          });
        };
        window.addEventListener('dsh-brain-memory-field', onOpen);
        return () => window.removeEventListener('dsh-brain-memory-field', onOpen);
      }, []);

      useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [open]);

      useEffect(() => {
        if (!open || !boxRef.current) return undefined;
        const node = boxRef.current;
        const onWheel = (event) => {
          event.preventDefault();
          const factor = Math.exp(-event.deltaY * 0.0012);
          setScale((prev) => Math.min(5, Math.max(0.35, prev * factor)));
        };
        node.addEventListener('wheel', onWheel, { passive: false });
        return () => node.removeEventListener('wheel', onWheel);
      }, [open]);

      if (!open) return null;

      const items = coords;

      const openNote = async (item) => {
        setReader({ title: item.title, text: '', loading: true });
        try {
          const response = await fetch('/dsh-brain/note?path=' + encodeURIComponent(item.rel) + '&body=1', { cache: 'no-store' });
          const payload = await response.json();
          setReader({ title: payload.title || item.title, text: payload.text ?? '', loading: false });
        } catch (err) {
          setReader({ title: item.title, text: String(err?.message ?? err), loading: false });
        }
      };

      return h('div', {
        'data-brain-ui': '1',
        'data-brain-concepts': '1',
        style: {
          position: 'fixed',
          inset: '0',
          zIndex: 2147482968,
          background: 'radial-gradient(circle at 50% 42%, #453d66 0%, #342e4f 58%, #241f38 100%)',
          display: 'flex',
          flexDirection: 'column',
          padding: '20px 24px 16px',
          color: '#e2e8f0',
        },
      }, [
        h('div', { key: 'head', style: { display: 'flex', alignItems: 'baseline', gap: '12px' } }, [
          h('span', { key: 't', style: { fontSize: '14px', fontWeight: 600, letterSpacing: '.16em', color: '#7dd3fc' } }, '记忆场'),
          h('span', { key: 'n', style: { fontSize: '11.5px', color: '#94a3b8' } },
            loading ? '正在投影…' : ('共 ' + items.length + ' 篇' + (axisName ? ' · 当前面：' + axisName : ' · 还没有选面'))),
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('span', { key: 'z', style: { fontSize: '11px', color: '#c4b5fd' } }, Math.round(scale * 100) + '%'),
          
          h('span', { key: 'x', onClick: () => setOpen(false), style: { fontSize: '11.5px', color: '#cbd5e1', cursor: 'pointer' } }, '关闭'),
        ]),
        h('div', { key: 'ask', style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', marginTop: '8px' } }, [
          h('input', {
            key: 'q',
            value: question,
            placeholder: '想一个问题',
            onChange: (event) => setQuestion(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); askAxis(); } },
            style: {
              flex: '0 1 620px',
              minWidth: '0',
              width: 'min(620px, 62vw)',
              padding: '6px 10px',
              borderRadius: '8px',
              border: '1px solid rgba(196,181,253,.35)',
              background: 'rgba(20,16,32,.6)',
              color: '#f1f5f9',
              fontSize: '12px',
              outline: 'none',
            },
          }),
          h('span', {
            key: 'go',
            onClick: askAxis,
            style: {
              fontSize: '12px',
              fontWeight: 600,
              color: asking ? '#94a3b8' : '#ddd6fe',
              cursor: asking ? 'default' : 'pointer',
              padding: '2px 6px',
            },
          }, asking ? '联想中…' : '联想'),
        ]),
        error ? h('div', { key: 'err', style: { marginTop: '8px', fontSize: '12px', color: '#fca5a5' } }, error) : null,
        h('div', {
          key: 'field',
          ref: boxRef,
          onMouseDown: (event) => {
            if (event.target.closest('[data-dot]')) return;
            dragRef.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
          },
          onMouseMove: (event) => {
            const drag = dragRef.current;
            if (!drag) return;
            setOffset({ x: drag.ox + (event.clientX - drag.x), y: drag.oy + (event.clientY - drag.y) });
          },
          onMouseUp: () => { dragRef.current = null; },
          onMouseLeave: () => { dragRef.current = null; },
          onClick: (event) => {
            if (event.target.closest('[data-dot]')) return;
            setPicked(null);
          },
          style: {
            position: 'relative',
            flex: '1 1 auto',
            marginTop: '12px',
            overflow: 'hidden',
            borderRadius: '16px',
            border: '1px solid rgba(196,181,253,.12)',
            background: 'radial-gradient(circle at 50% 50%, rgba(196,181,253,.10), transparent 64%)',
            cursor: dragRef.current ? 'grabbing' : 'grab',
            userSelect: 'none',
          },
        }, [
          h('div', {
            key: 'canvas',
            style: {
              position: 'absolute',
              inset: '0',
              transform: 'translate(' + offset.x + 'px, ' + offset.y + 'px) scale(' + scale + ')',
              transformOrigin: 'center center',
              transition: dragRef.current ? 'none' : 'transform 70ms linear',
            },
          }, (() => {
            const zoom = scale;
            const clusterRadius = 0.085 / Math.max(zoom, 0.28);
            const spread = (value) => Math.sign(value || 0) * Math.pow(Math.abs(value || 0), 0.66) * 50;
            const clusters = [];
            for (const item of items) {
              const px = item.x ?? 0;
              const py = item.y ?? 0;
              let target = null;
              for (const current of clusters) {
                if (Math.hypot(current.x - px, current.y - py) < clusterRadius) { target = current; break; }
              }
              if (!target) clusters.push({ x: px, y: py, members: [item] });
              else {
                const count = target.members.length;
                target.members.push(item);
                target.x = (target.x * count + px) / (count + 1);
                target.y = (target.y * count + py) / (count + 1);
              }
            }
            const nodes = [];
            for (const cluster of clusters) {
              if (cluster.members.length >= 2) nodes.push({ cluster });
              else nodes.push({ item: cluster.members[0] });
            }
            const canvasW = Math.max(420, window.innerWidth * 0.9);
            const canvasH = Math.max(280, window.innerHeight * 0.68);
            const entries = nodes.map((node, index) => {
              if (node.item) {
                const item = node.item;
                return {
                  kind: 'single', key: item.rel, item,
                  left: 50 + spread(item.x), top: 50 + spread(item.y),
                  label: String(item.title ?? ''), priority: 1, size: 9,
                };
              }
              const members = node.cluster.members;
              const count = members.length;
              let centerMember = members[0];
              let best = Infinity;
              for (const member of members) {
                const distance = Math.hypot((member.x ?? 0) - node.cluster.x, (member.y ?? 0) - node.cluster.y);
                if (distance < best) { best = distance; centerMember = member; }
              }
              return {
                kind: 'cluster', key: 'cluster-' + index, members,
                left: 50 + spread(node.cluster.x), top: 50 + spread(node.cluster.y),
                label: String(centerMember.title ?? '') + ' · ' + count,
                priority: count, size: Math.min(46, 9 * (1 + Math.log(count))),
              };
            });

            const occupied = [];
            const allowed = new Set();
            const ordered = entries.slice().sort((a, b) => {
              if (hover === b.key) return 1;
              if (hover === a.key) return -1;
              return b.priority - a.priority;
            });
            for (const entry of ordered) {
              if (!entry.label) continue;
              const px = (entry.left / 100) * canvasW;
              const py = (entry.top / 100) * canvasH;
              const width = entry.size + 8 + entry.label.length * 6.4;
              const box = { x1: px, y1: py - 9, x2: px + width, y2: py + 9 };
              const hit = occupied.some((other) => !(box.x2 < other.x1 || box.x1 > other.x2 || box.y2 < other.y1 || box.y1 > other.y2));
              if (hit && hover !== entry.key) continue;
              occupied.push(box);
              allowed.add(entry.key);
            }

            return entries.map((entry) => {
              const active = hover === entry.key;
              const showName = allowed.has(entry.key) || hover === entry.key;
              const finalSize = active && entry.kind === 'single' ? 12 : entry.size;
              return h('div', {
                key: entry.key,
                'data-dot': '1',
                onMouseEnter: () => setHover(entry.key),
                onMouseLeave: () => setHover(''),
                onClick: entry.kind === 'single'
                  ? (event) => {
                    event.stopPropagation();
                    const rect = event.currentTarget.getBoundingClientRect();
                    setPicked({ ...entry.item, px: rect.left, py: rect.bottom });
                  }
                  : (event) => {
                    event.stopPropagation();
                    const rect = event.currentTarget.getBoundingClientRect();
                    window.dispatchEvent(new CustomEvent('dsh-brain-cluster', {
                      detail: {
                        label: entry.label,
                        origin: { x: rect.left + finalSize / 2, y: rect.top + finalSize / 2, size: finalSize },
                        members: entry.members.map((m) => ({ rel: m.rel, title: m.title, x: m.x ?? 0, y: m.y ?? 0 })),
                      },
                    }));
                  },
                style: {
                  position: 'absolute',
                  left: entry.left + '%',
                  top: entry.top + '%',
                  width: finalSize + 'px',
                  height: finalSize + 'px',
                  transform: 'translate(-50%, -50%) scale(' + (1 / Math.max(zoom, 0.3)).toFixed(3) + ')',
                  cursor: 'pointer',
                },
              }, [
                h('svg', {
                  key: 'dot',
                  width: String(finalSize),
                  height: String(finalSize),
                  viewBox: '0 0 26 26',
                  style: { display: 'block', overflow: 'visible', transition: 'all 160ms ease' },
                }, [
                  h('defs', { key: 'defs' }, [
                    h('radialGradient', { key: 'g', id: 'mfGlow' }, [
                      h('stop', { key: 's1', offset: '0%', stopColor: 'rgba(196,181,253,.80)' }),
                      h('stop', { key: 's2', offset: '40%', stopColor: 'rgba(196,181,253,.28)' }),
                      h('stop', { key: 's3', offset: '100%', stopColor: 'rgba(196,181,253,0)' }),
                    ]),
                  ]),
                  h('circle', { key: 'halo', cx: '13', cy: '13', r: '13', fill: 'url(#mfGlow)', opacity: active ? 1 : 0.7 }),
                  h('circle', { key: 'core', cx: '13', cy: '13', r: '3.2', fill: active ? '#f5f3ff' : '#ddd6fe' }),
                ]),
                showName
                  ? h('span', {
                    key: 'label',
                    style: {
                      position: 'absolute',
                      left: (finalSize + 6) + 'px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      fontSize: '10.5px',
                      color: active ? '#ffffff' : '#f1f5f9',
                      whiteSpace: 'nowrap',
                      pointerEvents: 'none',
                      textShadow: '0 0 6px rgba(2,6,23,.9)',
                    },
                  }, entry.label)
                  : null,
              ]);
            });
          })()),
        ]),
        picked
          ? h('div', {
            key: 'picked',
            onClick: (event) => event.stopPropagation(),
            style: {
              position: 'fixed',
              left: Math.min(window.innerWidth - 320, Math.max(12, picked.px ?? 200)) + 'px',
              top: Math.min(window.innerHeight - 140, Math.max(12, (picked.py ?? 200) + 10)) + 'px',
              width: '300px',
              padding: '10px 12px',
              borderRadius: '10px',
              background: 'rgba(9,14,24,.97)',
              border: '1px solid rgba(196,181,253,.32)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              zIndex: 2147482980,
            },
          }, [
            h('div', { key: 't', style: { fontSize: '12px', color: '#f1f5f9' } }, String(picked.title ?? '')),
            h('div', { key: 'c', style: { fontSize: '10.5px', color: '#94a3b8' } }, picked.rel),
            h('div', { key: 'ops', style: { display: 'flex', gap: '10px', justifyContent: 'flex-end' } }, [
              h('span', { key: 'open', onClick: () => openNote(picked), style: { fontSize: '11px', color: '#c4b5fd', cursor: 'pointer' } }, '打开原文'),
              h('span', { key: 'close', onClick: () => setPicked(null), style: { fontSize: '11px', color: '#94a3b8', cursor: 'pointer' } }, '关闭'),
            ]),
          ])
          : null,
        reader
          ? h('div', {
            key: 'reader',
            onClick: (event) => event.stopPropagation(),
            style: {
              position: 'fixed',
              right: '18px',
              top: '56px',
              width: 'min(520px, 46vw)',
              maxHeight: '76vh',
              overflowY: 'auto',
              padding: '14px 16px',
              borderRadius: '14px',
              background: 'rgba(9,14,24,.98)',
              border: '1px solid rgba(196,181,253,.28)',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              zIndex: 2147482982,
            },
          }, [
            h('div', { key: 'h', style: { display: 'flex', gap: '8px', alignItems: 'center' } }, [
              h('span', { key: 't', style: { flex: '1 1 auto', fontSize: '12.5px', color: '#f1f5f9' } }, reader.title || ''),
              h('span', { key: 'x', onClick: () => setReader(null), style: { fontSize: '11px', color: '#94a3b8', cursor: 'pointer' } }, '关闭'),
            ]),
            h('div', { key: 'b', style: { fontSize: '12px', lineHeight: 1.9, color: '#cbd5e1', whiteSpace: 'pre-wrap' } }, reader.loading ? '读取中…' : reader.text),
          ])
          : null,
      ]);
    }

    function MemoryClusterView() {
      const [payload, setPayload] = useState(null);
      const [expanded, setExpanded] = useState(false);
      const [reader, setReader] = useState(null);

      useEffect(() => {
        const onOpen = (event) => {
          setExpanded(false);
          setReader(null);
          setPayload(event?.detail ?? null);
        };
        window.addEventListener('dsh-brain-cluster', onOpen);
        return () => window.removeEventListener('dsh-brain-cluster', onOpen);
      }, []);

      useEffect(() => {
        if (!payload) return undefined;
        const timer = setTimeout(() => setExpanded(true), 20);
        return () => clearTimeout(timer);
      }, [payload]);

      useEffect(() => {
        if (!payload) return undefined;
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          if (reader) setReader(null);
          else setPayload(null);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
      }, [payload, reader]);

      if (!payload) return null;

      const members = payload.members ?? [];
      const xs = members.map((m) => m.x ?? 0);
      const ys = members.map((m) => m.y ?? 0);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      const span = Math.max(maxX - minX, maxY - minY, 1e-6);

      const width = Math.min(760, window.innerWidth * 0.72);
      const height = Math.min(520, window.innerHeight * 0.68);
      const origin = payload.origin ?? { x: window.innerWidth / 2, y: window.innerHeight / 2, size: 20 };
      const dx = origin.x - window.innerWidth / 2;
      const dy = origin.y - window.innerHeight / 2;
      const startScale = Math.max(0.06, origin.size / width);

      const openNote = async (member) => {
        setReader({ title: member.title, text: '', loading: true });
        try {
          const response = await fetch('/dsh-brain/note?path=' + encodeURIComponent(member.rel) + '&body=1', { cache: 'no-store' });
          const data = await response.json();
          setReader({ title: data.title || member.title, text: data.text ?? '', loading: false });
        } catch (error) {
          setReader({ title: member.title, text: String(error?.message ?? error), loading: false });
        }
      };

      return h('div', {
        onClick: () => setPayload(null),
        style: {
          position: 'fixed',
          inset: '0',
          zIndex: 2147482995,
          background: expanded ? 'rgba(12,9,22,.30)' : 'rgba(12,9,22,0)',
          backdropFilter: expanded ? 'blur(14px) saturate(115%)' : 'blur(0px)',
          WebkitBackdropFilter: expanded ? 'blur(14px) saturate(115%)' : 'blur(0px)',
          transition: 'background 260ms ease, backdrop-filter 300ms ease',
          overflow: 'hidden',
        },
      }, [
        h('div', {
          key: 'field',
          onClick: (event) => event.stopPropagation(),
          style: {
            position: 'fixed',
            left: '50%',
            top: '50%',
            width: width + 'px',
            height: height + 'px',
            transformOrigin: 'center center',
            transform: expanded
              ? 'translate(-50%, -50%) scale(1)'
              : 'translate(-50%, -50%) translate(' + dx + 'px, ' + dy + 'px) scale(' + startScale.toFixed(3) + ')',
            opacity: expanded ? 1 : 0.4,
            transition: 'transform 420ms cubic-bezier(.2,.8,.2,1), opacity 320ms ease',
            background: 'transparent',
            pointerEvents: 'auto',
          },
        }, [
          h('div', {
            key: 'label',
            style: {
              position: 'absolute',
              left: '50%',
              top: '-6px',
              transform: 'translate(-50%, -100%)',
              fontSize: '12px',
              color: '#e9d5ff',
              whiteSpace: 'nowrap',
              textShadow: '0 0 10px rgba(2,6,23,.9)',
            },
          }, String(payload.label ?? '') + ' · ' + members.length + ' 篇'),
          ...members.map((member, index) => {
            const left = 50 + ((member.x - centerX) / span) * 82;
            const top = 50 + ((member.y - centerY) / span) * 82;
            return h('div', {
              key: member.rel + '-' + index,
              onClick: (event) => { event.stopPropagation(); openNote(member); },
              style: {
                position: 'absolute',
                left: left + '%',
                top: top + '%',
                transform: 'translate(-50%, -50%)',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer',
                opacity: expanded ? 1 : 0,
                transition: 'opacity 260ms ease ' + Math.min(240, index * 18) + 'ms',
              },
            }, [
              h('svg', {
                key: 'dot',
                width: '10',
                height: '10',
                viewBox: '0 0 26 26',
                style: { flex: '0 0 auto', display: 'block', overflow: 'visible' },
              }, [
                h('circle', { key: 'halo', cx: '13', cy: '13', r: '13', fill: 'rgba(196,181,253,.30)' }),
                h('circle', { key: 'core', cx: '13', cy: '13', r: '3.6', fill: '#ddd6fe' }),
              ]),
              h('span', {
                key: 'text',
                style: { fontSize: '11.5px', color: '#f8fafc', whiteSpace: 'nowrap', textShadow: '0 0 6px rgba(2,6,23,.95)' },
              }, String(member.title ?? '')),
            ]);
          }),
          reader
            ? h('div', {
              key: 'reader',
              onClick: (event) => event.stopPropagation(),
              style: {
                position: 'absolute',
                left: '50%',
                bottom: '4%',
                transform: 'translateX(-50%)',
                width: 'min(620px, 92%)',
                maxHeight: '58%',
                overflowY: 'auto',
                padding: '12px 14px',
                borderRadius: '10px',
                background: 'rgba(12,9,22,.97)',
                border: '1px solid rgba(196,181,253,.3)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              },
            }, [
              h('div', { key: 'h', style: { display: 'flex', gap: '8px', alignItems: 'center' } }, [
                h('span', { key: 't', style: { flex: '1 1 auto', fontSize: '12.5px', color: '#f1f5f9' } }, reader.title || ''),
                h('span', { key: 'x', onClick: () => setReader(null), style: { fontSize: '11px', color: '#94a3b8', cursor: 'pointer' } }, '关闭'),
              ]),
              h('div', { key: 'b', style: { fontSize: '12px', lineHeight: 1.9, color: '#cbd5e1', whiteSpace: 'pre-wrap' } }, reader.loading ? '读取中…' : reader.text),
            ])
            : null,
        ]),
      ]);
    }

    function MemoryClusterViewSafe() {
      return h(BrainErrorBoundary, null, h(MemoryClusterView));
    }

    function MemoryFieldSafe() {
      return h(BrainErrorBoundary, null, h(MemoryField));
    }

    function MindReaderSafe() {
      return h(BrainErrorBoundary, null, h(MindReader));
    }

    function MindReader() {
      const [open, setOpen] = useState(false);
      const [stage, setStage] = useState('idle');
      const [sessionId, setSessionId] = useState('');
      const [question, setQuestion] = useState('');
      const [askedCount, setAskedCount] = useState(0);
      const [item, setItem] = useState(null);
      const [stats, setStats] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [history, setHistory] = useState(null);
      const [countdown, setCountdown] = useState(0);
      const shownAt = useRef(0);

      const step = async (session, answer) => {
        setBusy(true);
        setError('');
        try {
          const response = await fetch('/dsh-brain/mindread/step', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: session ?? '', answer: answer ?? '' }),
          });
          const data = await response.json();
          if (!data.ok) throw new Error(data.error || '失败');
          if (data.stats) setStats(data.stats);
          if (data.stage === 'guess') {
            setStage('guess');
            setItem(data.item);
            setSessionId('');
            shownAt.current = Date.now();
          } else {
            setStage('question');
            setQuestion(data.question ?? '');
            setSessionId(data.sessionId ?? '');
            setAskedCount((data.askedCount ?? 0));
          }
        } catch (err) {
          setError(String(err?.message ?? err));
        } finally {
          setBusy(false);
        }
      };

      const start = () => {
        setStage('ready');
        setQuestion('');
        setItem(null);
        setSessionId('');
        setAskedCount(0);
      };

      const begin = () => {
        if (countdown > 0) return;
        setCountdown(3);
        const tick = (left) => {
          if (left <= 0) {
            setCountdown(0);
            setStage('question');
            setQuestion('');
            setItem(null);
            setSessionId('');
            setAskedCount(0);
            step('', '');
            return;
          }
          setCountdown(left);
          setTimeout(() => tick(left - 1), 1000);
        };
        setTimeout(() => tick(2), 1000);
      };

      const beginNow = () => {
        setStage('question');
        setQuestion('');
        setItem(null);
        setSessionId('');
        setAskedCount(0);
        step('', '');
      };

      const answer = (value) => {
        if (busy || stage !== 'question') return;
        step(sessionId, value);
      };

      const judge = async (verdict) => {
        if (!item || busy) return;
        setBusy(true);
        try {
          await fetch('/dsh-brain/mindread/verdict', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: item.id, verdict, latencyMs: Date.now() - shownAt.current }),
          });
        } catch {
          /* 忽略 */
        } finally {
          setBusy(false);
        }
        setStage('idle');
        setItem(null);
        start();
      };

      const loadHistory = async () => {
        if (history) {
          setHistory(null);
          return;
        }
        try {
          const response = await fetch('/dsh-brain/mindread/history?limit=60', { cache: 'no-store' });
          const data = await response.json();
          setHistory(data.items ?? []);
          if (data.stats) setStats(data.stats);
        } catch {
          setHistory([]);
        }
      };

      useEffect(() => {
        const onOpen = () => {
          setOpen(true);
          setHistory(null);
          start();
        };
        window.addEventListener('dsh-brain-mindread', onOpen);
        return () => window.removeEventListener('dsh-brain-mindread', onOpen);
      }, []);

      useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') { setOpen(false); return; }
          if (busy) return;
          if (stage === 'ready') {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              begin();
            }
          } else if (stage === 'question') {
            if (event.key === '1') answer('是');
            if (event.key === '2') answer('不是');
            if (event.key === '3') answer('不确定');
          } else if (stage === 'guess') {
            if (event.key === '1') judge('like');
            if (event.key === '2') judge('unlike');
            if (event.key === '3') judge('unsure');
          }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [open, stage, busy, sessionId, item]);

      if (!open) return null;

      const padBtn = (key, label, hint, onClick, tone) => h('button', {
        key,
        onClick,
        disabled: busy,
        style: {
          flex: '1 1 0',
          padding: '12px 10px',
          borderRadius: '12px',
          border: '1px solid ' + tone.border,
          background: tone.bg,
          color: tone.color,
          fontSize: '14px',
          fontWeight: 600,
          cursor: busy ? 'default' : 'pointer',
          display: 'flex',
          flexDirection: 'column',
          gap: '3px',
          alignItems: 'center',
        },
      }, [label, h('span', { key: 'h', style: { fontSize: '10.5px', fontWeight: 400, opacity: .65 } }, hint)]);

      return h('div', {
        style: {
          position: 'fixed',
          inset: '0',
          zIndex: 2147482960,
          background: 'rgba(241,245,249,.55)',
          backdropFilter: 'blur(18px) saturate(120%)',
          WebkitBackdropFilter: 'blur(18px) saturate(120%)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
        },
      }, [
        h('div', {
          key: 'panel',
          style: {
            width: 'min(660px, 92vw)',
            maxHeight: '84vh',
            overflowY: 'auto',
            borderRadius: '18px',
            background: 'rgba(248,250,252,.97)',
            border: '1px solid rgba(56,189,248,.28)',
            boxShadow: '0 24px 70px rgba(15,23,42,.18), 0 0 0 1px rgba(255,255,255,.6) inset',
            padding: '22px 24px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          },
        }, [
          h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: '10px' } }, [
            h('span', { key: 't', style: { fontSize: '12px', letterSpacing: '.14em', color: '#0284c7' } },
              stage === 'ready'
                ? '读心师 · 准备'
                : (stage === 'guess' ? '读心师 · 推断' : '读心师 · 第 ' + (askedCount + 1) + ' 问')),
            h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
            stats
              ? h('span', { key: 's', style: { fontSize: '11px', color: '#94a3b8' } },
                '已读 ' + (stats.total ?? 0) + ' 次')
              : null,
            h('span', { key: 'h', onClick: loadHistory, style: { fontSize: '11.5px', color: '#94a3b8', cursor: 'pointer' } },
              history ? '收起历史' : '历史'),
            h('span', { key: 'x', onClick: () => setOpen(false), style: { fontSize: '11.5px', color: '#94a3b8', cursor: 'pointer' } }, '关闭'),
          ]),
          error ? h('div', { key: 'err', style: { fontSize: '12.5px', color: '#b91c1c' } }, error) : null,
          history
            ? (() => {
              const groups = [];
              const map = new Map();
              // 只保留判定为「像」的结论
              const shown = history.filter((row) => row.verdict === 'like');
              for (const row of shown) {
                const when = new Date(row.at ?? Date.now());
                const key = when.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
                if (!map.has(key)) {
                  map.set(key, []);
                  groups.push({ key, rows: map.get(key), when });
                }
                map.get(key).push(row);
              }
              const today = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
              const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
              const label = (key) => (key === today ? '今天' : (key === yesterday ? '昨天' : key));
              if (!shown.length) {
                return h('div', {
                  key: 'hist',
                  style: { padding: '18px 4px', fontSize: '12.5px', color: '#94a3b8' },
                }, '还没有「像」的结论。判定为「像」的读心记录会留在这里。');
              }
              return h('div', {
                key: 'hist',
                style: {
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '16px',
                  maxHeight: '58vh',
                  overflowY: 'auto',
                  paddingRight: '6px',
                  marginTop: '2px',
                },
              }, groups.map((group) => h('div', { key: group.key, style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, [
                h('div', {
                  key: 'h',
                  style: {
                    position: 'sticky',
                    top: '0',
                    zIndex: 2,
                    background: 'linear-gradient(180deg, #fffdf8 70%, rgba(255,253,248,0))',
                    padding: '2px 0 6px',
                    fontSize: '10.5px',
                    letterSpacing: '.12em',
                    color: '#a8a29e',
                  },
                }, label(group.key)),
                ...group.rows.map((row, index) => {
                  const when = new Date(row.at ?? Date.now());
                  const time = when.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
                  const rich = Boolean(row.insight);
                  return h('div', {
                    key: row.id,
                    style: {
                      display: 'flex',
                      gap: '12px',
                      alignItems: 'flex-start',
                    },
                  }, [
                    h('div', {
                      key: 'rail',
                      style: {
                        flex: '0 0 auto',
                        width: '46px',
                        paddingTop: '2px',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-end',
                        gap: '4px',
                      },
                    }, [
                      h('span', {
                        key: 't',
                        style: { fontSize: '10.5px', color: '#a8a29e', fontVariantNumeric: 'tabular-nums' },
                      }, time),
                      h('span', {
                        key: 'dot',
                        style: {
                          width: '5px',
                          height: '5px',
                          borderRadius: '50%',
                          marginRight: '1px',
                          background: rich ? 'rgba(180,83,9,.55)' : 'rgba(148,163,184,.55)',
                        },
                      }),
                    ]),
                    h('div', {
                      key: 'body',
                      style: {
                        flex: '1 1 auto',
                        minWidth: '0',
                        borderRadius: '10px',
                        border: rich ? '1px solid rgba(56,189,248,.22)' : '1px solid rgba(15,23,42,.07)',
                        background: rich ? 'rgba(240,249,255,.85)' : '#ffffff',
                        padding: rich ? '11px 13px' : '9px 12px',
                        fontSize: rich ? '13px' : '12.5px',
                        lineHeight: rich ? 1.95 : 1.75,
                        color: rich ? '#334155' : '#64748b',
                        whiteSpace: 'pre-wrap',
                      },
                    }, row.insight || row.guess || ''),
                  ]);
                }),
              ])));
            })()
            : null,
          history
            ? null
            : stage === 'ready'
            ? h('div', {
              key: 'ready',
              style: {
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '20px',
                padding: '26px 8px 10px',
              },
            }, [
              h('style', { key: 'kf' },
                '@keyframes mrPulse{0%,100%{transform:scale(.94);opacity:.75}50%{transform:scale(1.04);opacity:1}}'
                + '@keyframes mrRing{0%{transform:scale(.55);opacity:.5}100%{transform:scale(1.7);opacity:0}}'
                + '@keyframes mrSpin{from{transform:rotate(0)}to{transform:rotate(360deg)}}'
                + '@keyframes mrFadeIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}'),
              h('div', {
                key: 'orb',
                style: {
                  position: 'relative',
                  width: '176px',
                  height: '176px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                },
              }, [
                h('div', {
                  key: 'r1',
                  style: {
                    position: 'absolute',
                    inset: '0',
                    borderRadius: '50%',
                    border: '1px solid rgba(56,189,248,.35)',
                    animation: 'mrRing 3.6s ease-out infinite',
                  },
                }),
                h('div', {
                  key: 'r2',
                  style: {
                    position: 'absolute',
                    inset: '0',
                    borderRadius: '50%',
                    border: '1px solid rgba(99,102,241,.28)',
                    animation: 'mrRing 3.6s ease-out infinite',
                    animationDelay: '1.8s',
                  },
                }),
                h('div', {
                  key: 'dash',
                  style: {
                    position: 'absolute',
                    inset: '12px',
                    borderRadius: '50%',
                    border: '1px dashed rgba(56,189,248,.35)',
                    animation: 'mrSpin 14s linear infinite',
                  },
                }),
                h('div', {
                  key: 'core',
                  style: {
                    position: 'relative',
                    width: '118px',
                    height: '118px',
                    flex: '0 0 auto',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    animation: 'mrPulse 3.6s ease-in-out infinite',
                    filter: 'drop-shadow(0 0 24px rgba(56,189,248,.6))',
                  },
                }, [
                  h('svg', {
                    key: 'svg',
                    width: '118',
                    height: '118',
                    viewBox: '0 0 118 118',
                    style: { display: 'block' },
                  }, [
                    h('defs', { key: 'defs' }, [
                      h('radialGradient', { key: 'g', id: 'mrOrb', cx: '36%', cy: '30%', r: '74%' }, [
                        h('stop', { key: 's1', offset: '0%', stopColor: '#e0f2fe' }),
                        h('stop', { key: 's2', offset: '55%', stopColor: '#38bdf8' }),
                        h('stop', { key: 's3', offset: '100%', stopColor: '#4f46e5' }),
                      ]),
                    ]),
                    h('circle', { key: 'c', cx: '59', cy: '59', r: '59', fill: 'url(#mrOrb)' }),
                  ]),
                  countdown > 0
                    ? h('span', {
                      key: 'n',
                      style: { position: 'absolute', fontSize: '42px', fontWeight: 300, color: '#ffffff', fontVariantNumeric: 'tabular-nums' },
                    }, String(countdown))
                    : h('span', {
                      key: 'dot',
                      style: { position: 'absolute', width: '9px', height: '9px', borderRadius: '50%', background: 'rgba(255,255,255,.92)' },
                    }),
                ]),
              ]),
              h('div', {
                key: 'copy',
                style: {
                  textAlign: 'center',
                  fontSize: '14px',
                  lineHeight: 2,
                  color: '#475569',
                  maxWidth: '430px',
                  animation: 'mrFadeIn 800ms ease both',
                },
              }, countdown > 0
                ? '把注意力放到那件事上…'
                : '想清楚此刻你真正想弄明白的那一件事。'),
              countdown > 0
                ? null
                : h('button', {
                  key: 'go',
                  onClick: begin,
                  style: {
                    fontSize: '13px',
                    fontWeight: 600,
                    padding: '11px 28px',
                    borderRadius: '999px',
                    border: 'none',
                    cursor: 'pointer',
                    color: '#ffffff',
                    background: 'linear-gradient(135deg, #0ea5e9, #6366f1)',
                    boxShadow: '0 8px 24px rgba(56,189,248,.35)',
                    animation: 'mrFadeIn 900ms ease both',
                    animationDelay: '300ms',
                  },
                }, '想好了，开始'),
            ])
            : stage === 'guess'
            ? h('div', { key: 'guess', style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
              h('div', { key: 'g', style: { fontSize: '20px', lineHeight: 1.65, fontWeight: 600, color: '#1f2937' } }, item?.guess ?? ''),
              item?.insight
                ? h('div', {
                  key: 'i',
                  style: {
                    fontSize: '13px',
                    lineHeight: 1.95,
                    color: '#334155',
                    background: 'rgba(2,132,199,.05)',
                    borderLeft: '3px solid rgba(2,132,199,.45)',
                    borderRadius: '8px',
                    padding: '10px 12px',
                    whiteSpace: 'pre-wrap',
                  },
                }, item.insight)
                : null,
              item?.evidence?.length
                ? h('div', { key: 'e', style: { fontSize: '11.5px', color: '#94a3b8', lineHeight: 1.7 } }, '依据：' + item.evidence.join('；'))
                : null,
              h('div', { key: 'ops', style: { display: 'flex', gap: '10px', marginTop: '4px' } }, [
                padBtn('like', '像', '1', () => judge('like'), { border: 'rgba(4,120,87,.3)', bg: 'rgba(4,120,87,.08)', color: '#047857' }),
                padBtn('unlike', '不像', '2', () => judge('unlike'), { border: 'rgba(185,28,28,.28)', bg: 'rgba(185,28,28,.06)', color: '#b91c1c' }),
                padBtn('unsure', '不确定', '3', () => judge('unsure'), { border: 'rgba(15,23,42,.14)', bg: 'rgba(15,23,42,.04)', color: '#475569' }),
              ]),
            ])
            : h('div', { key: 'question', style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, [
              h('div', {
                key: 'q',
                style: { minHeight: '72px', display: 'flex', alignItems: 'center', fontSize: '19px', lineHeight: 1.65, fontWeight: 600, color: '#1f2937' },
              }, busy && !question ? '正在想第一个问题…' : (question || '按「重新开始」')),
              h('div', { key: 'ops', style: { display: 'flex', gap: '10px' } }, [
                padBtn('yes', '是', '1', () => answer('是'), { border: 'rgba(4,120,87,.3)', bg: 'rgba(4,120,87,.08)', color: '#047857' }),
                padBtn('no', '不是', '2', () => answer('不是'), { border: 'rgba(185,28,28,.28)', bg: 'rgba(185,28,28,.06)', color: '#b91c1c' }),
                padBtn('dunno', '不确定', '3', () => answer('不确定'), { border: 'rgba(15,23,42,.14)', bg: 'rgba(15,23,42,.04)', color: '#475569' }),
              ]),
            ]),
          h('div', { key: 'foot', style: { display: 'flex', alignItems: 'center', gap: '12px' } }, [
            history
              ? null
              : h('span', { key: 'again', onClick: start, style: { fontSize: '11px', color: '#94a3b8', cursor: 'pointer' } }, '重新开始'),
            h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
            h('span', { key: 'tip', style: { fontSize: '10.5px', color: '#cbd5e1' } }, '这是模型推测，不是事实'),
          ]),
        ]),
      ]);
    }

    function IdeaPageSafe() {
      return h(BrainErrorBoundary, null, h(IdeaPage));
    }

    function IdeaPage() {
      const [open, setOpen] = useState(false);
      const [items, setItems] = useState({ items: [], categories: [] });
      const [filter, setFilter] = useState('全部');
      const [title, setTitle] = useState('');
      const [text, setText] = useState('');
      const [msg, setMsg] = useState('');
      const [busy, setBusy] = useState(false);
      const [viewing, setViewing] = useState(null);
      const [confirmClose, setConfirmClose] = useState(false);
      const [confirmDelete, setConfirmDelete] = useState(false);
      const [related, setRelated] = useState([]);
      const [coach, setCoach] = useState(null);
      const [dataPoints, setDataPoints] = useState(null);
      const [dataBusy, setDataBusy] = useState(false);
      const dataJob = useRef(null);
      const dataPointsRef = useRef(null);
      const lastCoachKey = useRef("");
      const [veilLinger, setVeilLinger] = useState(false);
      const [copiedHint, setCopiedHint] = useState('');
      const lingerTimer = useRef(null);
      const [dataAsk, setDataAsk] = useState({ open: false, value: "", busy: false, items: null, error: "" });
      const [shiftOn, setShiftOn] = useState(false);
      const [coachOpen, setCoachOpen] = useState(false);
      const coachCache = useRef(new Map());
      const lastCoachText = useRef('');
      const editorRef = useRef(null);
      const shiftTimer = useRef(null);
      const [mirrorRect, setMirrorRect] = useState(null);
      const [selection, setSelection] = useState(null);
      const [selectedText, setSelectedText] = useState('');
      const [annotation, setAnnotation] = useState(null);
      const [annotateBusy, setAnnotateBusy] = useState(false);
      const annotateJob = useRef(null);
      const [relatedBusy, setRelatedBusy] = useState(false);
      const [coachBusy, setCoachBusy] = useState(false);
      const [mention, setMention] = useState(null);
      const [mentionTip, setMentionTip] = useState(null);
      const mentionTimer = useRef(null);
      const mousePos = useRef({ x: 0, y: 0 });
      const thinkTimer = useRef(null);
      const coachStart = useRef(0);

      const editorValue = () => (viewing ? viewing.text : text);

      const setEditorValue = (next) => {
        if (viewing) setViewing({ ...viewing, text: next });
        else setText(next);
      };

      // 光标前若刚敲了 #，用「光标前那句话」去检索相近记忆/概念
      const refreshMention = (value, caret) => {
        setMentionTip(null);
        const before = value.slice(0, caret);
        const match = before.match(/([#@])([^\s#@【】\[\]]{0,20})$/);
        if (!match) { setMention(null); return; }
        const hashIndex = before.length - match[0].length;
        const sentenceStart = Math.max(
          before.lastIndexOf(String.fromCharCode(10), hashIndex - 1),
          before.lastIndexOf(String.fromCharCode(12290), hashIndex - 1),
          before.lastIndexOf(String.fromCharCode(65281), hashIndex - 1),
          before.lastIndexOf(String.fromCharCode(65311), hashIndex - 1),
        ) + 1;
        const context = before.slice(sentenceStart, hashIndex).trim();
        const trigger = match[1];
        const mode = trigger === "@" ? "concept" : "note";
        const query = (context ? context + " " : "") + match[2];
        const pos = mousePos.current;
        setMention((prev) => ({
          hashIndex,
          caret,
          query,
          trigger,
          mode,
          x: pos.x,
          y: pos.y,
          index: prev && prev.query === query ? prev.index : 0,
          items: prev && prev.query === query ? prev.items : [],
          loading: true,
        }));
        if (mentionTimer.current) clearTimeout(mentionTimer.current);
        mentionTimer.current = setTimeout(async () => {
          try {
            const response = await fetch("/dsh-brain/mention?mode=" + mode + "&exclude=" + encodeURIComponent(String(viewing?.file ?? "")) + "&q=" + encodeURIComponent(query.slice(0, 200)), { cache: "no-store" });
            const payload = await response.json();
            setMention((prev) => (prev && prev.hashIndex === hashIndex
              ? { ...prev, loading: false, items: payload.ok ? (payload.items ?? []) : [] }
              : prev));
          } catch {
            setMention((prev) => (prev && prev.hashIndex === hashIndex ? { ...prev, loading: false, items: [] } : prev));
          }
        }, 260);
      };

      const showMentionTip = async (entry, event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const x = Math.min(window.innerWidth - 300, rect.right + 10);
        const y = Math.min(window.innerHeight - 160, rect.top - 4);
        setMentionTip({ rel: entry.rel, title: entry.title, text: entry.text ?? "", loading: true, x, y });
        try {
          const response = await fetch("/dsh-brain/note?path=" + encodeURIComponent(entry.rel) + "&body=1", { cache: "no-store" });
          const payload = await response.json();
          const head = String(payload.text ?? "").replace(/^#\s.*$/m, "").trim().slice(0, 220);
          setMentionTip((prev) => (prev && prev.rel === entry.rel ? { ...prev, text: head, loading: false } : prev));
        } catch {
          setMentionTip((prev) => (prev && prev.rel === entry.rel ? { ...prev, loading: false } : prev));
        }
      };

      const applyMention = (entry) => {
        if (!mention) return;
        const value = editorValue();
        const insert = "[[" + entry.title + "]]";
        // # 前面若只有一个空格或制表符，顺手吃掉它，避免链接前留一个孤立空白
        let start = mention.hashIndex;
        const prevChar = value.slice(Math.max(0, start - 1), start);
        if (prevChar === " " || prevChar === "　" || prevChar === "\t") start -= 1;
        const next = value.slice(0, start) + insert + value.slice(mention.caret);
        setEditorValue(next);
        setMention(null);
        setMentionTip(null);
        const caret = start + insert.length;
        requestAnimationFrame(() => {
          const node = editorRef.current;
          if (node) {
            node.focus();
            node.setSelectionRange(caret, caret);
          }
        });
      };

      const askData = async () => {
        const question = dataAsk.value.trim();
        if (!question || dataAsk.busy) return;
        setDataAsk((prev) => ({ ...prev, busy: true, error: "" }));
        try {
          const response = await fetch("/dsh-brain/data-query", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ question, context: (viewing ? viewing.text : text).slice(0, 1200) }),
          });
          const payload = await response.json();
          const items = payload.ok ? (payload.items ?? []) : [];
          if (items.length) {
            const merged = [...(dataPointsRef.current ?? [])];
            for (const item of items) {
              const key = (String(item.meaning ?? item.why ?? "") + "|" + String(item.figure ?? "")).replace(/\s+/g, "").slice(0, 60);
              if (merged.some((row) => (String(row.meaning ?? row.why ?? "") + "|" + String(row.figure ?? "")).replace(/\s+/g, "").slice(0, 60) === key)) continue;
              merged.push(item);
            }
            dataPointsRef.current = merged;
            setDataPoints(merged);
            const cachedEntry = coachCache.current.get(lastCoachKey.current);
            if (cachedEntry) cachedEntry.data = merged;
          }
          setDataAsk((prev) => ({
            ...prev,
            busy: false,
            items,
            error: payload.ok ? "" : (payload.error || "查询失败"),
          }));
        } catch (error) {
          setDataAsk((prev) => ({ ...prev, busy: false, items: [], error: String(error?.message ?? error) }));
        }
      };

      const loadDataPoints = async (sourceText) => {
        const value = String(sourceText ?? "").trim();
        if (value.length < 20) { setDataPoints(null); return []; }
        const token = Date.now();
        dataJob.current = token;
        setDataBusy(true);
        try {
          const response = await fetch("/dsh-brain/data-points", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: value.slice(0, 3000) }),
          });
          const payload = await response.json();
          if (dataJob.current !== token) return;
          const items = payload.ok ? (payload.items ?? []) : [];
          dataPointsRef.current = items;
          setDataPoints(items);
          return items;
        } catch {
          if (dataJob.current === token) setDataPoints([]);
          return [];
        } finally {
          if (dataJob.current === token) setDataBusy(false);
        }
      };

      const loadIdeas = async () => {
        try {
          const response = await fetch('/dsh-brain/ideas', { cache: 'no-store' });
          const data = await response.json();
          setItems({ items: data.items ?? [], categories: data.categories ?? [] });
        } catch {
          setItems({ items: [], categories: [] });
        }
      };

      // 右键菜单 -> 打开这一页
      useEffect(() => {
        const onOpen = () => {
          setOpen(true);
          setViewing(null);
          setTitle('');
          setText('');
          setMsg('');
          setConfirmClose(false);
          setConfirmDelete(false);
          setRelated([]);
          setAnnotation(null);
          setCoach(null);
          setCoachOpen(false);
          setDataPoints(null);
          setDataBusy(false);
          loadIdeas();
        };
        window.addEventListener('dsh-brain-idea-open', onOpen);
        return () => window.removeEventListener('dsh-brain-idea-open', onOpen);
      }, []);

      // 正文变化时跑一次语义联想（只在写新的时候）
      useEffect(() => {
        if (!open || viewing) {
          setRelated([]);
          return undefined;
        }
        const value = text.trim();
        if (value.length < 10) {
          setRelated([]);
          return undefined;
        }
        if (thinkTimer.current) clearTimeout(thinkTimer.current);
        thinkTimer.current = setTimeout(async () => {
          setRelatedBusy(true);
          try {
            const response = await fetch('/dsh-brain/think', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ text: value.slice(-300), k: 4 }),
            });
            const data = await response.json();
            setRelated(Array.isArray(data.hits) ? data.hits : []);
          } catch {
            setRelated([]);
          } finally {
            setRelatedBusy(false);
          }
        }, 900);
        return () => {
          if (thinkTimer.current) clearTimeout(thinkTimer.current);
        };
      }, [text, open, viewing]);

      const requestClose = () => {
        if ((viewing ? viewing.text : text).trim() && !viewing) {
          setConfirmClose(true);
          return;
        }
        setOpen(false);
      };

      const save = async () => {
        // 只去掉尾部空白；开头的缩进（Tab / 全角空格）是正文的一部分
        const body = text.replace(/\s+$/, '');
        if (!body.trim() || busy) return;
        setBusy(true);
        setMsg('');
        try {
          const response = await fetch('/dsh-brain/idea', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: body, title: title.trim() }),
          });
          const data = await response.json();
          if (!data.ok) throw new Error(data.error || '保存失败');
          setMsg('已记下：' + data.title + ' · ' + (data.category ?? ''));
          setText('');
          setTitle('');
          loadIdeas();
        } catch (error) {
          setMsg('保存失败：' + String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };

      const applyIndent = (forward) => {
        const node = editorRef.current;
        const whole = viewing ? viewing.text : text;
        const start = node?.selectionStart ?? whole.length;
        const end = node?.selectionEnd ?? whole.length;
        const unit = '\u3000\u3000';
        const lineStart = whole.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const lineEndAt = whole.indexOf('\n', end);
        const blockEnd = lineEndAt === -1 ? whole.length : lineEndAt;
        const lines = whole.slice(lineStart, blockEnd).split('\n');
        const nextLines = forward
          ? lines.map((line) => unit + line)
          : lines.map((line) => line.replace(/^(\u3000\u3000|\u3000| {1,4})/, ''));
        const nextBlock = nextLines.join('\n');
        const delta = forward ? unit.length : Math.min(lines[0].length, lines[0].length - nextLines[0].length);
        const next = whole.slice(0, lineStart) + nextBlock + whole.slice(blockEnd);
        if (viewing) setViewing({ ...viewing, text: next });
        else setText(next);
        const pos = Math.max(lineStart, start + (forward ? delta : -delta));
        requestAnimationFrame(() => {
          const editor = editorRef.current;
          if (!editor) return;
          editor.selectionStart = pos;
          editor.selectionEnd = pos;
        });
      };

      const runCoach = async () => {
        let cacheKey = "";
        let cached = null;
        const node = editorRef.current;
        const whole = viewing ? viewing.text : text;
        const sel = node
          ? { start: node.selectionStart ?? 0, end: node.selectionEnd ?? 0 }
          : { start: 0, end: 0 };
        const hasSelection = sel.end > sel.start;
        const picked = hasSelection ? whole.slice(sel.start, sel.end).slice(0, 300) : '';
        cacheKey = whole + "@@" + sel.start + ":" + sel.end;
        cached = coachCache.current.get(cacheKey);
        if (hasSelection) {
          setSelection({ start: sel.start, end: sel.start + picked.length });
          setSelectedText(picked);
        } else {
          setSelection(null);
          setSelectedText('');
        }
        if (cached) {
          setCoach(cached.coach);
          setRelated(cached.related ?? []);
          dataPointsRef.current = cached.data ?? null;
          setDataPoints(cached.data ?? null);
          lastCoachKey.current = cacheKey;
          setCoachOpen(true);
          return;
        }
        if (coachBusy) return;
        setCoachBusy(true);
        try {
          const response = await fetch('/dsh-brain/coach', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ full: whole, selection: picked }),
          });
          const data = await response.json();
          if (data.ok) {
            setCoach(data);
            setRelated(Array.isArray(data.hits) ? data.hits : []);
            coachCache.current.set(cacheKey, { coach: data, related: Array.isArray(data.hits) ? data.hits : [], data: dataPointsRef.current ?? null });
            lastCoachKey.current = cacheKey;
            loadDataPoints(whole).then((items) => {
              const item = coachCache.current.get(cacheKey);
              if (item) item.data = items;
            });
          } else {
            setCoach({ error: data.error || '点评失败' });
          }
        } catch (error) {
          setCoach({ error: String(error?.message ?? error) });
        } finally {
          setCoachBusy(false);
        }
      };

      const applySuggestion = () => {
        const target = String(coach?.suggestion?.with ?? '');
        const whole = viewing ? viewing.text : text;
        let range = selection;
        if (!range) {
          const source = String(coach?.suggestion?.replace ?? '');
          const at = source ? whole.indexOf(source) : -1;
          if (at >= 0) range = { start: at, end: at + source.length };
        }
        if (!target || !range) return;
        const next = whole.slice(0, range.start) + target + whole.slice(range.end);
        if (viewing) setViewing({ ...viewing, text: next });
        else setText(next);
        coachStart.current = range.start + target.length;
        setSelection({ start: range.start, end: range.start + target.length });
        setMsg('已替换选中的文字');
      };

      const ignoreSuggestion = () => {
        if (selection) coachStart.current = Math.max(coachStart.current, selection.end);
        setCoach(null);
        setSelection(null);
        setSelectedText('');
        setMsg('已忽略这条建议');
      };

      // 按住 Shift 满 1 秒出现教练浮层；Shift+T 替换，Shift+B 忽略
      useEffect(() => {
        if (!open) return undefined;
        const onDown = (event) => {
          if (event.key === 'Shift') {
            if (event.repeat || shiftTimer.current) return;
            shiftTimer.current = setTimeout(() => {
              shiftTimer.current = null;
              const node = editorRef.current;
              if (node) {
                const rect = node.getBoundingClientRect();
                setMirrorRect({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });
              }
              setShiftOn(true);
              setCoachOpen(true);
              runCoach();
            }, 1000);
            return;
          }
          if (event.key === 'Escape' && coachOpen) {
            event.preventDefault();
            setCoachOpen(false);
            setCoach(null);
            setDataPoints(null);
            setDataAsk({ open: false, value: "", busy: false, items: null, error: "" });
            return;
          }
          if (event.shiftKey && String(event.key).toLowerCase() === 't') {
            event.preventDefault();
            applySuggestion();
            return;
          }
          if (event.shiftKey && String(event.key).toLowerCase() === 'b') {
            event.preventDefault();
            ignoreSuggestion();
          }
        };
        const onUp = (event) => {
          if (event.key === 'Shift') {
            if (shiftTimer.current) {
              clearTimeout(shiftTimer.current);
              shiftTimer.current = null;
            }
            setShiftOn(false);
            setMirrorRect(null);
          }
        };
        const onBlur = () => {
          if (shiftTimer.current) {
            clearTimeout(shiftTimer.current);
            shiftTimer.current = null;
          }
          setShiftOn(false);
          setMirrorRect(null);
        };
        window.addEventListener('keydown', onDown);
        window.addEventListener('keyup', onUp);
        window.addEventListener('blur', onBlur);
        return () => {
          window.removeEventListener('keydown', onDown);
          window.removeEventListener('keyup', onUp);
          window.removeEventListener('blur', onBlur);
        };
      }, [open, viewing, text, coach, coachBusy]);


      const splitChunks = (value) => {
        const paragraphs = String(value ?? '').split(/\n{1,}/).map((row) => row.replace(/\s+$/, '')).filter((row) => row.trim());
        const chunks = [];
        let current = '';
        for (const paragraph of paragraphs) {
          if ((current + '\n' + paragraph).length > 700 && current) {
            chunks.push(current);
            current = paragraph;
          } else {
            current = current ? current + '\n' + paragraph : paragraph;
          }
        }
        if (current) chunks.push(current);
        return chunks.length ? chunks : [String(value ?? '')];
      };

      const syncAnnotation = () => {
        const job = annotateJob.current;
        if (!job) return;
        setAnnotation({
          total: job.total,
          done: job.done,
          items: job.collected.slice(),
          error: job.error || undefined,
        });
      };

      const runAnnotate = async () => {
        if (!viewing || annotateBusy) return;
        const chunks = splitChunks(viewing.text);
        annotateJob.current = { total: chunks.length, done: 0, collected: [], dismissed: new Set(), error: '' };
        setAnnotateBusy(true);
        syncAnnotation();
        for (let index = 0; index < chunks.length; index += 1) {
          const job = annotateJob.current;
          if (!job) break;
          try {
            const response = await fetch('/dsh-brain/coach', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ full: chunks[index], mode: 'annotate' }),
            });
            const data = await response.json();
            if (!data.ok) throw new Error(data.error || '批注失败');
            for (const item of data.items ?? []) {
              if (!job.dismissed.has(item.quote)) job.collected.push(item);
            }
          } catch (error) {
            job.error = String(error?.message ?? error);
          }
          job.done = index + 1;
          syncAnnotation();
        }
        setAnnotateBusy(false);
        syncAnnotation();
        if (viewing) {
          fetch('/dsh-brain/ideas/mark', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ file: viewing.file }),
          }).then(() => loadIdeas()).catch(() => {});
        }
      };

      const applyAnnotation = (index) => {
        const job = annotateJob.current;
        const current = job ? job.collected : (annotation?.items ?? []);
        const item = current[index];
        if (!viewing || !item) return;
        const quote = String(item.quote ?? '');
        const found = locateQuoteLocal(viewing.text, quote);
        const replacement = String(item.with ?? '');
        if (job) job.dismissed.add(quote);
        if (!found || !replacement) {
          if (job) job.collected = job.collected.filter((row) => row !== item);
          else setAnnotation({ ...annotation, items: current.filter((_, i) => i !== index) });
          setMsg('原文已变化，跳过这一条');
          syncAnnotation();
          return;
        }
        setViewing({
          ...viewing,
          text: viewing.text.slice(0, found.at) + replacement + viewing.text.slice(found.at + found.len),
        });
        if (job) job.collected = job.collected.filter((row) => row !== item);
        else setAnnotation({ ...annotation, items: current.filter((_, i) => i !== index) });
        setMsg('已替换这一句，记得保存修改');
        syncAnnotation();
      };

      const ignoreAnnotation = (index) => {
        const job = annotateJob.current;
        const current = job ? job.collected : (annotation?.items ?? []);
        const item = current[index];
        if (!item) return;
        if (job) {
          job.dismissed.add(String(item.quote ?? ''));
          job.collected = job.collected.filter((row) => row !== item);
        } else if (annotation) {
          setAnnotation({ ...annotation, items: current.filter((_, i) => i !== index) });
        }
        syncAnnotation();
      };


      const saveEdit = async () => {
        if (!viewing || busy) return;
        setBusy(true);
        setMsg('');
        try {
          const response = await fetch('/dsh-brain/ideas/update', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ file: viewing.file, title: viewing.title, text: viewing.text }),
          });
          const data = await response.json();
          if (!data.ok) throw new Error(data.error || '保存失败');
          setMsg('已更新');
          loadIdeas();
        } catch (error) {
          setMsg('保存失败：' + String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };

      const hasDraft = () => Boolean((viewing ? viewing.text : text).trim());

      useEffect(() => {
        if (!open) return undefined;
        const timer = setTimeout(() => {
          try {
            const draft = viewing ? { file: viewing.file, text: viewing.text } : { title, text };
            window.localStorage.setItem('dsh-brain-idea-draft', JSON.stringify(draft));
          } catch {
            /* 忽略 */
          }
        }, 400);
        return () => clearTimeout(timer);
      }, [open, text, title, viewing]);

      const tryOpen = async (item) => {
        if (item.file === viewing?.file) return;
        const body = (viewing ? viewing.text : text).replace(/\s+$/, '');
        if (body.trim()) {
          try {
            // 正在看的那篇 → 原地更新；新写的草稿 → 才另存一篇
            const response = viewing
              ? await fetch('/dsh-brain/ideas/update', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ file: viewing.file, title: viewing.title, text: body }),
              })
              : await fetch('/dsh-brain/idea', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ text: body, title: title.trim() }),
              });
            const data = await response.json();
            if (!data.ok) throw new Error(data.error || '保存失败');
            setMsg('已自动保存：' + (data.title ?? ''));
            setText('');
            setTitle('');
            loadIdeas();
          } catch (error) {
            setMsg('自动保存失败，已取消切换：' + String(error?.message ?? error));
            return;
          }
        }
        openIdea(item);
      };

      const openIdea = async (item) => {
        setAnnotation(null);
        try {
          const response = await fetch('/dsh-brain/note?path=' + encodeURIComponent(item.file) + '&body=1&t=' + Date.now(), { cache: 'no-store' });
          const data = await response.json();
          const rawText = String(data.text ?? '');
          const rows = rawText.split('\n');
          const titleLine = '# ' + String(item.title ?? '').trim();
          while (rows.length && rows[0].trim() === titleLine) rows.shift();
          setViewing({ ...item, text: rows.join('\n') });
        } catch {
          setViewing({ ...item, text: item.excerpt });
        }
      };

      const removeIdea = async () => {
        if (!viewing) return;
        try {
          const response = await fetch('/dsh-brain/ideas/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ file: viewing.file }),
          });
          const data = await response.json();
          if (!data.ok) throw new Error(data.error || '删除失败');
          setViewing(null);
          setConfirmDelete(false);
          setMsg('已删除');
          loadIdeas();
        } catch (error) {
          setMsg('删除失败：' + String(error?.message ?? error));
          setConfirmDelete(false);
        }
      };

      if (!open) return null;

      const visible = (items.items ?? []).filter((row) => filter === '全部' || row.category === filter);
      const stamp = viewing?.captured ? viewing.captured.slice(0, 16) : (() => {
        const now = new Date();
        const week = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
        const pad = (n) => String(n).padStart(2, '0');
        return now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日 周' + week + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes());
      })();

      return h('div', {
        'data-brain-idea': '1',
        'data-brain-note': viewing ? String(viewing.title ?? '') : '',
        style: {
          position: 'fixed',
          inset: '0',
          zIndex: 2147482900,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '6vh 24px',
          background: 'radial-gradient(circle at 50% 0%, rgba(248,250,252,.97), rgba(226,232,240,.96) 55%, rgba(203,213,225,.95) 100%)',
          animation: 'dshBrainFade 300ms ease both',
          color: '#0f172a',
        },
      }, h('div', {
        style: {
          width: 'min(1000px, 94vw)',
          height: '88vh',
          display: 'flex',
          borderRadius: '14px',
          background: '#ffffff',
          border: '1px solid rgba(15,23,42,.10)',
          boxShadow: '0 24px 60px rgba(2,6,23,.18)',
          overflow: 'hidden',
        },
      }, [
        h('div', {
          key: 'side',
          style: {
            flex: '0 0 236px',
            display: 'flex',
            flexDirection: 'column',
            minHeight: '0',
            borderRight: '1px solid rgba(15,23,42,.08)',
            background: 'rgba(248,250,252,.9)',
          },
        }, [
          h('div', {
            key: 'head',
            style: { padding: '18px 16px 10px', fontSize: '13px', fontWeight: 600, letterSpacing: '.06em', color: '#334155' },
          }, '想法'),
          h('div', {
            key: 'filters',
            style: { display: 'flex', flexWrap: 'wrap', gap: '6px', padding: '0 14px 12px' },
          }, [
            h('span', {
              key: 'all',
              onClick: () => setFilter('全部'),
              style: {
                fontSize: '11px',
                padding: '3px 10px',
                borderRadius: '999px',
                cursor: 'pointer',
                color: filter === '全部' ? '#ffffff' : '#475569',
                background: filter === '全部' ? '#0284c7' : 'rgba(15,23,42,.06)',
              },
            }, '全部'),
            ...(items.categories ?? []).map((row) => h('span', {
              key: row.name,
              onClick: () => setFilter(row.name),
              style: {
                fontSize: '11px',
                padding: '3px 10px',
                borderRadius: '999px',
                cursor: 'pointer',
                color: filter === row.name ? '#ffffff' : '#475569',
                background: filter === row.name ? '#0284c7' : 'rgba(15,23,42,.06)',
              },
            }, row.name + ' ' + row.count)),
          ]),
          h('div', {
            key: 'list',
            style: { flex: '1 1 auto', minHeight: '0', overflowY: 'auto', padding: '0 8px 12px' },
          }, visible.length
            ? visible.map((row) => h('div', {
              key: row.file,
              onClick: () => tryOpen(row),
              style: {
                padding: '8px 10px',
                borderRadius: '8px',
                cursor: 'pointer',
                background: viewing?.file === row.file ? 'rgba(2,132,199,.10)' : 'transparent',
              },
            }, [
              h('div', {
                key: 't',
                style: { fontSize: '12px', color: '#1e293b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, row.title),
              h('div', {
                key: 'm',
                style: { fontSize: '10.5px', color: '#94a3b8', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px' },
              }, [
                h('span', { key: 'x' }, (row.captured || '').slice(5, 16) + ' · ' + row.category),
                row.annotated
                  ? h('span', { key: 'an', style: { padding: '0 5px', borderRadius: '999px', background: 'rgba(2,132,199,.10)', color: '#0369a1', fontSize: '10px' } }, '已批注')
                  : null,
              ]),
            ]))
            : h('div', { key: 'empty', style: { padding: '10px 12px', fontSize: '11.5px', color: '#94a3b8' } }, '还没有写过想法')),
        ]),
        h('div', {
          key: 'main',
          style: { flex: '1 1 auto', minWidth: '0', display: 'flex', flexDirection: 'column', padding: '18px 24px 16px' },
        }, [
          h('div', {
            key: 'head',
            style: { display: 'flex', alignItems: 'baseline', gap: '10px', marginBottom: '10px' },
          }, [
            viewing
              ? h('span', {
                key: 'back',
                onClick: () => { setViewing(null); setConfirmDelete(false); },
                style: { fontSize: '12px', color: '#0369a1', cursor: 'pointer' },
              }, '← 写新的')
              : null,
            h('span', { key: 't', style: { fontSize: '15px', fontWeight: 600, letterSpacing: '.04em' } }, viewing ? viewing.title : '写想法'),
            viewing
              ? h('span', { key: 'c', style: { fontSize: '11px', color: '#64748b' } }, viewing.category + ' · ' + (viewing.captured || ''))
              : null,
            h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
            h('span', {
              key: 'close',
              onClick: () => requestClose(),
              style: { fontSize: '12px', color: '#64748b', cursor: 'pointer' },
            }, '关闭'),
          ]),
          h('style', {
            key: 'coach-css',
            dangerouslySetInnerHTML: {
              __html: '@keyframes dshBrainBreath{0%,100%{box-shadow:0 0 0 rgba(56,189,248,0)}50%{box-shadow:0 0 16px rgba(56,189,248,.55)}}',
            },
          }),
          h('div', {
            key: 'editor',
            style: {
              flex: '1 1 auto',
              minHeight: '0',
              display: 'flex',
              flexDirection: 'column',
              padding: '12px 14px 10px',
              background: viewing ? 'rgba(248,250,252,.7)' : '#f8fafc',
              border: '1px solid rgba(15,23,42,.12)',
              borderRadius: '10px',
            },
          }, [
            h('input', {
              key: 'title',
              value: viewing ? viewing.title : title,
              onChange: (event) => {
                if (viewing) setViewing({ ...viewing, title: event.target.value });
                else setTitle(event.target.value);
              },
              placeholder: viewing ? '' : '标题',
              style: {
                border: 'none',
                outline: 'none',
                background: 'transparent',
                fontSize: '19px',
                fontWeight: 600,
                color: '#0f172a',
                fontFamily: 'inherit',
                padding: '0 0 8px',
                width: '100%',
                boxSizing: 'border-box',
              },
            }),
            h('div', {
              key: 'bar',
              style: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' },
            }, [
              h('span', {
                key: 'date',
                style: { flex: '0 0 auto', fontSize: '11px', color: '#94a3b8', fontVariantNumeric: 'tabular-nums' },
              }, stamp),
              h('span', { key: 'line', style: { flex: '0 0 50%', height: '1px', background: 'rgba(15,23,42,.10)' } }),
            ]),
            (annotation && (annotation.items ?? []).length)
              ? h(AnnotatedReader, {
                key: 'reader',
                text: viewing ? viewing.text : text,
                items: annotation.items,
                label: annotateBusy
                  ? 'AI 正在逐段检查… ' + (annotation.done ?? 0) + '/' + (annotation.total ?? 1)
                  : 'AI 批注 · ' + (annotation.items ?? []).length + ' 条 · 已检查 ' + (annotation.done ?? 0) + '/' + (annotation.total ?? 1) + ' 段',
                onApply: (index) => applyAnnotation(index),
                onIgnore: (index) => ignoreAnnotation(index),
              })
              : h('textarea', {
                            key: 'ta',
                            ref: editorRef,
                            value: viewing ? viewing.text : text,
                            onChange: (event) => {
                              if (viewing) setViewing({ ...viewing, text: event.target.value });
                              else setText(event.target.value);
                              if (coachOpen) { setCoachOpen(false); setCoach(null); setDataPoints(null); }
                              refreshMention(event.target.value, event.target.selectionStart ?? 0);
                            },
                            onMouseMove: (event) => { mousePos.current = { x: event.clientX, y: event.clientY }; },
                            onBlur: () => { setTimeout(() => setMention(null), 150); },
                            onKeyDown: (event) => {
                              if (mention) {
                                if (event.key === "ArrowDown") {
                                  event.preventDefault();
                                  setMention((prev) => (prev ? { ...prev, index: Math.min((prev.items?.length ?? 1) - 1, (prev.index ?? 0) + 1) } : prev));
                                  return;
                                }
                                if (event.key === "ArrowUp") {
                                  event.preventDefault();
                                  setMention((prev) => (prev ? { ...prev, index: Math.max(0, (prev.index ?? 0) - 1) } : prev));
                                  return;
                                }
                                if (event.key === "Enter" && (mention.items?.length ?? 0) > 0) {
                                  event.preventDefault();
                                  applyMention(mention.items[mention.index ?? 0]);
                                  return;
                                }
                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  setMention(null);
                                  return;
                                }
                              }
                              if (!viewing && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                                save();
                                return;
                              }
                              if (event.key === 'Tab') {
                                event.preventDefault();
                                applyIndent(!event.shiftKey);
                              }
                            },
                            style: {
                              flex: '1 1 auto',
                              minHeight: '0',
                              width: '100%',
                              boxSizing: 'border-box',
                              padding: '0',
                              fontSize: '13.5px',
                              lineHeight: 1.9,
                              color: '#0f172a',
                              background: 'transparent',
                              border: 'none',
                              resize: 'none',
                              outline: 'none',
                              fontFamily: 'inherit',
                            },
                          }),
          ]),
          mention
            ? h('div', {
              key: 'mention',
              style: {
                position: "fixed",
                left: Math.min(window.innerWidth - 320, Math.max(8, mention.x)) + "px",
                top: Math.min(window.innerHeight - 40, Math.max(8, mention.y + 14)) + "px",
                width: "300px",
                maxHeight: "260px",
                overflowY: "auto",
                padding: "6px",
                borderRadius: "10px",
                background: "rgba(255,255,255,.99)",
                border: "1px solid rgba(56,189,248,.35)",
                boxShadow: "0 16px 40px rgba(15,23,42,.18)",
                zIndex: 2147482990,
              },
            }, [
              h('div', { key: 'cap', style: { fontSize: '9.5px', color: '#94a3b8', padding: '2px 8px 4px' } },
                mention.mode === 'concept' ? '@ 引用概念' : '# 引用记忆'),
              mentionTip
                ? h('div', {
                  key: 'tip',
                  style: {
                    position: "fixed",
                    left: mentionTip.x + "px",
                    top: mentionTip.y + "px",
                    width: "260px",
                    padding: "8px 10px",
                    borderRadius: "9px",
                    background: "rgba(255,255,255,.99)",
                    border: "1px solid rgba(56,189,248,.32)",
                    boxShadow: "0 12px 30px rgba(15,23,42,.16)",
                    zIndex: 2147482991,
                    pointerEvents: "none",
                  },
                }, [
                  h('div', { key: 't', style: { fontSize: "11px", color: "#0284c7", marginBottom: "4px" } }, mentionTip.title),
                  h('div', { key: 'b', style: { fontSize: "11px", lineHeight: 1.7, color: "#475569", whiteSpace: "pre-wrap" } },
                    mentionTip.loading ? "读取中…" : (mentionTip.text || "（暂无正文）")),
                ])
                : null,
              mention.loading && !(mention.items?.length)
                ? h('div', { key: 'l', style: { fontSize: "11px", color: "#94a3b8", padding: "6px 8px" } }, '正在找…')
                : (mention.items ?? []).length
                  ? (mention.items ?? []).map((entry, index) => h('div', {
                    key: entry.rel + "-" + index,
                    onMouseDown: (event) => { event.preventDefault(); applyMention(entry); },
                    onMouseEnter: (event) => { setMention((prev) => (prev ? { ...prev, index } : prev)); showMentionTip(entry, event); },
                    onMouseLeave: () => setMentionTip(null),
                    style: {
                      padding: "5px 8px",
                      borderRadius: "7px",
                      cursor: "pointer",
                      background: (mention.index ?? 0) === index ? "rgba(14,165,233,.12)" : "transparent",
                      display: "flex",
                      alignItems: "baseline",
                      gap: "6px",
                    },
                  }, [
                    h('span', { key: 't', style: { fontSize: "12px", color: "#0f172a", flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, String(entry.title ?? '').replace(/^(ideas|weread|clips|captures|explains|inbox)\//, '').replace(/\.md$/i, '')),
                    h('span', { key: 'k', style: { fontSize: "9.5px", color: entry.kind === "concept" ? "#0ea5e9" : "#a8a29e" } }, entry.kind === "concept" ? "概念" : "记忆"),
                  ]))
                  : [h('div', { key: 'e', style: { fontSize: "11px", color: "#94a3b8", padding: "6px 8px" } }, '没有找到相近的内容')],
            ])
            : null,
          h('div', {
            key: 'foot',
            style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '10px' },
          }, [
            confirmClose
              ? h('span', { key: 'cc', style: { flex: '1 1 auto', fontSize: '11.5px', color: '#b45309' } }, '内容还没保存，确定要关掉吗？')
              : h('span', { key: 'msg', style: { flex: '1 1 auto', fontSize: '11.5px', color: '#64748b' } }, msg),
            confirmClose
              ? h('button', {
                key: 'keep',
                onClick: () => setConfirmClose(false),
                style: {
                  fontSize: '12px',
                  padding: '6px 14px',
                  borderRadius: '999px',
                  border: '1px solid rgba(15,23,42,.16)',
                  background: 'transparent',
                  color: '#475569',
                  cursor: 'pointer',
                },
              }, '继续写')
              : null,
            confirmClose
              ? h('button', {
                key: 'drop',
                onClick: () => { setConfirmClose(false); setOpen(false); setText(''); setTitle(''); },
                style: {
                  fontSize: '12px',
                  fontWeight: 600,
                  padding: '6px 16px',
                  borderRadius: '999px',
                  border: 'none',
                  color: '#ffffff',
                  background: '#b45309',
                  cursor: 'pointer',
                },
              }, '放弃并关闭')
              : null,
            viewing
              ? h('button', {
                key: 'annotate',
                onClick: () => runAnnotate(),
                disabled: annotateBusy,
                style: {
                  fontSize: '12px',
                  fontWeight: 600,
                  padding: '6px 14px',
                  borderRadius: '999px',
                  border: '1px solid rgba(2,132,199,.35)',
                  background: 'rgba(2,132,199,.08)',
                  color: '#0369a1',
                  cursor: annotateBusy ? 'default' : 'pointer',
                },
              }, annotateBusy ? '批注中…' : 'AI 批注')
              : null,
            annotation && (annotation.items ?? []).length
              ? h('span', {
                key: 'annotate-exit',
                onClick: () => { annotateJob.current = null; setAnnotation(null); },
                style: { fontSize: '12px', color: '#94a3b8', cursor: 'pointer' },
              }, '退出批注')
              : null,
            viewing
              ? h('button', {
                key: 'save-edit',
                onClick: () => saveEdit(),
                disabled: busy,
                style: {
                  fontSize: '12px',
                  fontWeight: 600,
                  padding: '6px 16px',
                  borderRadius: '999px',
                  border: 'none',
                  cursor: busy ? 'default' : 'pointer',
                  color: '#ffffff',
                  background: busy ? '#94a3b8' : '#0284c7',
                },
              }, busy ? '保存中…' : '保存修改')
              : null,
            viewing && !confirmDelete
              ? h('button', {
                key: 'del',
                onClick: () => setConfirmDelete(true),
                style: {
                  fontSize: '12px',
                  padding: '6px 14px',
                  borderRadius: '999px',
                  border: '1px solid rgba(185,28,28,.3)',
                  background: 'transparent',
                  color: '#b91c1c',
                  cursor: 'pointer',
                },
              }, '删除')
              : null,
            viewing && confirmDelete
              ? h('span', { key: 'dc', style: { fontSize: '11.5px', color: '#b91c1c' } }, '确定删除？')
              : null,
            viewing && confirmDelete
              ? h('button', {
                key: 'dok',
                onClick: () => removeIdea(),
                style: {
                  fontSize: '12px',
                  fontWeight: 600,
                  padding: '6px 16px',
                  borderRadius: '999px',
                  border: 'none',
                  color: '#ffffff',
                  background: '#b91c1c',
                  cursor: 'pointer',
                },
              }, '确认删除')
              : null,
            !viewing && !confirmClose
              ? h('button', {
                key: 'cancel',
                onClick: () => requestClose(),
                style: {
                  fontSize: '12px',
                  padding: '6px 14px',
                  borderRadius: '999px',
                  border: '1px solid rgba(15,23,42,.16)',
                  background: 'transparent',
                  color: '#475569',
                  cursor: 'pointer',
                },
              }, '取消')
              : null,
            !viewing && !confirmClose
              ? h('button', {
                key: 'save',
                onClick: () => save(),
                disabled: busy || !text.trim(),
                style: {
                  fontSize: '12px',
                  fontWeight: 600,
                  padding: '6px 16px',
                  borderRadius: '999px',
                  border: 'none',
                  cursor: busy || !text.trim() ? 'default' : 'pointer',
                  color: '#ffffff',
                  background: busy || !text.trim() ? '#94a3b8' : '#0284c7',
                },
              }, busy ? '保存中…' : '保存')
              : null,
          ]),
        ]),
(dataAsk.open || veilLinger || coachOpen || Boolean(coach))
          ? h('div', {
            key: 'shift-veil',
            'data-brain-ui': '1',
            onClick: () => {
              if (dataAsk.open) {
                setDataAsk((prev) => ({ ...prev, open: false }));
                return;
              }
              setCoachOpen(false);
              setCoach(null);
              setDataPoints(null);
              setDataAsk({ open: false, value: "", busy: false, items: null, error: "" });
              setVeilLinger(false);
            },
            style: {
              position: 'fixed',
              inset: '0',
              zIndex: 2147482950,
              background: 'rgba(241,245,249,.28)',
              backdropFilter: 'blur(9px) saturate(120%)',
              WebkitBackdropFilter: 'blur(9px) saturate(120%)',
              animation: 'dshBrainFade 180ms ease both',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '14px',
              padding: '24px',
              pointerEvents: 'auto',
              userSelect: 'text',
              WebkitUserSelect: 'text',
            },
          }, [
            coach?.suggestion?.with
              ? h('div', {
                key: 'highlight',
                style: {
                  width: 'min(760px, 88vw)',
                  padding: '14px 18px 12px',
                  borderRadius: '12px',
                  background: '#ffffff',
                  border: '1px solid rgba(56,189,248,.55)',
                  color: '#0c4a6e',
                  fontSize: '13.5px',
                  fontWeight: 600,
                  lineHeight: 1.85,
                  animation: 'dshBrainBreath 2400ms ease-in-out infinite',
                  pointerEvents: 'auto',
                },
              }, [
                selectedText
                  ? h('div', {
                    key: 'origin',
                    style: {
                      fontSize: '11.5px',
                      fontWeight: 400,
                      color: '#94a3b8',
                      textDecoration: 'line-through',
                      textDecorationColor: 'rgba(148,163,184,.6)',
                      marginBottom: '6px',
                      whiteSpace: 'pre-wrap',
                    },
                  }, selectedText)
                  : null,
                h('div', { key: 'text', style: { whiteSpace: 'pre-wrap' } }, coach.suggestion.with),
                h('div', {
                  key: 'hint',
                  style: { marginTop: '6px', fontSize: '10.5px', fontWeight: 400, color: '#0284c7', letterSpacing: '.04em' },
                }, 'Shift + T 替换选中的文字 · Shift + B 忽略'),
              ])
              : null,
            h('div', {
              key: 'content',
              onClick: (event) => event.stopPropagation(),
              onMouseDown: (event) => event.stopPropagation(),
              onMouseUp: (event) => {
                event.stopPropagation();
                const selected = String(window.getSelection()?.toString() ?? '').trim();
                if (!selected) return;
                if (navigator.clipboard?.writeText) navigator.clipboard.writeText(selected).catch(() => {});
                setCopiedHint(selected.length > 18 ? selected.slice(0, 18) + '…' : selected);
                setTimeout(() => setCopiedHint(''), 1400);
              },
              style: {
                width: 'min(760px, 88vw)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                padding: '4px 6px',
                color: '#0f172a',
                fontSize: '13px',
                lineHeight: 1.9,
                pointerEvents: 'auto',
                userSelect: 'text',
                cursor: 'text',
              },
            }, [
              h('div', {
                key: 'copied',
                style: {
                  fontSize: '10.5px',
                  color: '#0284c7',
                  minHeight: '15px',
                  opacity: copiedHint ? 1 : 0,
                  transition: 'opacity 160ms ease',
                },
              }, copiedHint ? '已复制：' + copiedHint : ''),
              h('div', { key: 'l', style: { fontSize: '10.5px', letterSpacing: '.1em', color: '#64748b' } },
                coachBusy ? '教练在看…' : '写作教练'),
              coach?.praise ? h('div', { key: 'p', style: { color: '#047857' } }, ['✓ ', coach.praise]) : null,
              coach?.critique ? h('div', { key: 'c', style: { color: '#b45309' } }, ['△ ', coach.critique]) : null,
              (coach?.next ?? []).map((row, index) => h('div', { key: 'n-' + index, style: { color: '#334155' } }, ['→ ', row])),
              coach?.next?.length || dataBusy || (dataPoints && dataPoints.length)
                ? h('div', {
                  key: 'data',
                  style: {
                    marginTop: "7px",
                    paddingTop: "7px",
                    borderTop: "1px dashed rgba(148,163,184,.35)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "3px",
                  },
                }, [
                  h('div', {
                    key: 'h',
                    onClick: () => setDataAsk((prev) => ({ ...prev, open: !prev.open })),
                    style: {
                      fontSize: "10px",
                      letterSpacing: ".08em",
                      color: "#64748b",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                    },
                  }, [
                    h('span', { key: 't' }, dataBusy ? "数据提示 · 正在找…" : "数据提示 · 请自行核对来源"),
                    h('span', { key: 'q', style: { fontSize: "9.5px", color: "#94a3b8" } }, dataAsk.open ? "收起" : "查数据"),
                  ]),
                  false && dataAsk.open
                    ? h('div', {
                      key: 'ask',
                      style: { display: "flex", alignItems: "center", gap: "6px", marginTop: "2px" },
                    }, [
                      h('input', {
                        key: 'in',
                        value: dataAsk.value,
                        placeholder: "例如：人脑情绪脑与理性脑的神经元数量各是多少",
                        onChange: (event) => setDataAsk((prev) => ({ ...prev, value: event.target.value })),
                        onKeyDown: (event) => {
                          if (event.key === "Enter") { event.preventDefault(); askData(); }
                          if (event.key === "Escape") setDataAsk((prev) => ({ ...prev, open: false }));
                        },
                        style: {
                          flex: "1 1 auto",
                          minWidth: "0",
                          padding: "4px 8px",
                          borderRadius: "7px",
                          border: "1px solid rgba(15,23,42,.14)",
                          fontSize: "11.5px",
                          outline: "none",
                          background: "#ffffff",
                        },
                      }),
                      h('span', {
                        key: 'go',
                        onClick: askData,
                        style: { fontSize: "11px", color: dataAsk.busy ? "#94a3b8" : "#0284c7", cursor: "pointer", padding: "3px 5px" },
                      }, dataAsk.busy ? "…" : "查询"),
                    ])
                    : null,
                  dataAsk.error
                    ? h('div', { key: 'e', style: { fontSize: "11px", color: "#b91c1c" } }, dataAsk.error)
                    : null,
                  ...(dataAsk.items ?? []).map((row, index) => h('div', {
                    key: "q-" + index,
                    style: { fontSize: "12px", color: "#0f172a", lineHeight: 1.75 },
                  }, [
                    h('span', { key: 'm', style: { color: "#334155" } }, row.meaning ?? row.why ?? ''),
                    (row.meaning ?? row.why) ? ' ' : null,
                    h('span', { key: 'f', style: { color: "#0369a1", fontWeight: 600 } }, row.figure),
                    row.support
                      ? h('span', { key: 'w', style: { color: "#64748b" } }, '，' + row.support)
                      : null,
                    row.source
                      ? h('span', { key: 's', style: { color: "#94a3b8", fontSize: "10.5px" } }, '（' + row.source + '）')
                      : null,
                  ])),
                  ...(dataBusy && !(dataPoints && dataPoints.length)
                    ? []
                    : (dataPoints ?? []).map((row, index) => h('div', {
                      key: "d-" + index,
                      style: {
                        fontSize: "12px",
                        color: "#0f172a",
                        lineHeight: 1.75,
                        paddingBottom: "10px",
                        marginBottom: index === (dataPoints ?? []).length - 1 ? 0 : "10px",
                        borderBottom: index === (dataPoints ?? []).length - 1 ? "none" : "1px solid rgba(148,163,184,.22)",
                      },
                    }, [
                      h('span', { key: 'm', style: { color: "#334155" } }, row.meaning ?? ''),
                      row.meaning ? ' ' : null,
                      h('span', { key: 'f', style: { color: "#0369a1", fontWeight: 600 } }, row.figure),
                      (row.support ?? row.why)
                        ? h('span', { key: 'w', style: { color: "#64748b" } }, '，' + (row.support ?? row.why))
                        : null,
                      row.source
                        ? h('span', { key: 's', style: { color: "#94a3b8", fontSize: "10.5px" } }, '（' + row.source + '）')
                        : null,
                    ]))),
                ])
                : null,
              coach?.error ? h('div', { key: 'e', style: { color: '#b91c1c' } }, coach.error) : null,
            ]),
            dataAsk.open
              ? h('div', {
                key: 'ask-float',
                onClick: (event) => event.stopPropagation(),
                style: {
                  position: 'fixed',
                  left: '50%',
                  top: '38%',
                  transform: 'translate(-50%, -50%)',
                  width: 'min(520px, 86vw)',
                  padding: '14px 16px 12px',
                  borderRadius: '14px',
                  background: 'rgba(255,255,255,.99)',
                  border: '1px solid rgba(56,189,248,.45)',
                  boxShadow: '0 24px 60px rgba(15,23,42,.28)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  pointerEvents: 'auto',
                  zIndex: 2147482956,
                },
              }, [
                h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
                  h('span', { key: 't', style: { flex: '1 1 auto', fontSize: '12px', color: '#0284c7', letterSpacing: '.06em' } }, '查数据'),
                  h('span', {
                    key: 'x',
                    onClick: () => setDataAsk((prev) => ({ ...prev, open: false })),
                    style: { cursor: 'pointer', fontSize: '11px', color: '#94a3b8' },
                  }, '关闭'),
                ]),
                h('input', {
                  key: 'in',
                  autoFocus: true,
                  value: dataAsk.value,
                  placeholder: '例如：人脑情绪脑与理性脑的神经元数量各是多少',
                  onChange: (event) => setDataAsk((prev) => ({ ...prev, value: event.target.value })),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') { event.preventDefault(); askData(); }
                  },
                  style: {
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '7px 10px',
                    borderRadius: '8px',
                    border: '1px solid rgba(15,23,42,.14)',
                    fontSize: '12.5px',
                    outline: 'none',
                    background: '#ffffff',
                  },
                }),
                h('div', { key: 'ops', style: { display: 'flex', justifyContent: 'flex-end' } }, [
                  h('span', {
                    key: 'go',
                    onClick: askData,
                    style: {
                      fontSize: '12px',
                      fontWeight: 600,
                      color: dataAsk.busy ? '#94a3b8' : '#0284c7',
                      cursor: dataAsk.busy ? 'default' : 'pointer',
                      padding: '2px 6px',
                    },
                  }, dataAsk.busy ? '查询中…' : '查询'),
                ]),
                dataAsk.error
                  ? h('div', { key: 'e', style: { fontSize: '11.5px', color: '#b91c1c' } }, dataAsk.error)
                  : null,
                ...(dataAsk.items ?? []).map((row, index) => h('div', {
                  key: 'q-' + index,
                  style: { fontSize: '12px', color: '#0f172a', lineHeight: 1.75, display: 'flex', gap: '6px' },
                }, [
                  h('span', { key: 'm', style: { color: '#334155' } }, row.meaning ?? ''),
                  row.meaning ? ' ' : null,
                  h('span', { key: 'f', style: { color: '#0369a1', fontWeight: 600 } }, row.figure),
                  (row.support ?? row.why)
                    ? h('span', { key: 'w', style: { color: '#64748b' } }, '，' + (row.support ?? row.why))
                    : null,
                  row.source
                    ? h('span', { key: 's', style: { color: '#94a3b8', fontSize: '10.5px' } }, '（' + row.source + '）')
                    : null,
                ])),
              ])
              : null,
          ])
          : null,
      ]));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'brain-indicator',
          order: 2,
        }, StatusLampSafe));

        // 居中模态挂在整个框架的覆盖层上（root 作用域的 shell.overlay 覆盖三列）。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-confirm-modal',
          order: 1000,
        }, ConfirmModalSafe));

        // 「正在添加记忆」的加载动画，同层但层级略低、不挡点击。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-memory-spinner',
          order: 999,
        }, MemorySpinnerSafe));

        // 启动回顾：只有真有更新时才出现，点任意位置关闭。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-review',
          order: 1001,
        }, ReviewOverlaySafe));

        // 记忆联想树：点状态灯打开。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-explorer',
          order: 1002,
        }, BrainExplorerSafe));

        // 属性画像：常驻会话右侧。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-profile',
          order: 1003,
        }, ProfilePanelSafe));

        // 写想法：全局浮层，避免被底部 composer 的层叠上下文压住。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-idea',
          order: 1004,
        }, IdeaPageSafe));

        // 划词解释：选中一段话，跟随鼠标弹出。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-explain',
          order: 1006,
        }, ExplainPopoverSafe));

        // 概念场：状态灯右键进入。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-concepts',
          order: 1007,
        }, ConceptFieldSafe));

        // 引用角标：每条助手消息右上角，悬停看引用的记忆。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-citations',
          order: 9985,
        }, CitationBadgesSafe));

        // 同步体检：右下角橙色圈，只在异常时出现。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-sync-alert',
          order: 9992,
        }, SyncAlertSafe));

        // 计划：模型生成的横向时间轴。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-plan-timeline',
          order: 9986,
        }, PlanTimelineSafe));

        // 计划：纯文字备忘，7 天过期。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-memo',
          order: 9987,
        }, MemoPanelSafe));

        // 聚类放大：毛玻璃浮层。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-cluster-view',
          order: 9991,
        }, MemoryClusterViewSafe));

        // 记忆场：全部记忆的二维投影（全部记忆页按 Shift 进入）。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-memory-field',
          order: 9989,
        }, MemoryFieldSafe));

        // 设置页：插件条目里显示账号与退出。
        ctx.inject(['settingsScope'], (scoped) => {
          scoped.slots.inject('settings.plugin.item', () => scoped.slots.register({
            name: 'settings.plugin.item',
            key: '@local/dsh-brain',
          }, AccountSettings));
        });

        // 插件详情页（当前这套界面）用的是 bundle.config 插槽
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: '@local/dsh-brain',
        }, (ownerProps) => (ownerProps?.view === 'summary' ? null : h(AccountSettings))));

        // 账号闸门：没有有效登录时挡住界面。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-account',
          order: 9999,
        }, AccountGateSafe));

        // 品牌徽标：右下角圆环 + LOGO，可拖动。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-brand',
          order: 9988,
        }, BrandBadgeSafe));

        // 便签：Alt+N 唤起，最高层级。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-sticky',
          order: 9990,
        }, StickyNotesSafe));

        // 读心师：状态灯右键进入。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'brain-mindread',
          order: 1005,
        }, MindReaderSafe));
      },
    };
  },
});
