import {
  Boxes,
  GitCompare,
  KeyRound,
  LayoutDashboard,
  Network,
  Radar,
  Scale,
  Search,
  Settings2,
  Waypoints,
} from 'lucide-react';
import { Component, type FormEvent, lazy, type ReactNode, Suspense, useEffect, useState } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import {
  createClient,
  eventPath,
  queryClient,
  type Session,
  SessionContext,
  savedKey,
  shortRef,
  toError,
  useLoad,
  useSession,
} from './api.js';
import { applyTheme, savedTheme, type Theme } from './theme.js';
import { Button, Dialog, Empty, ErrorNote, Field, Input } from './ui.js';

const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  lazy(async () => ({ default: (await load())[name] }));
const Overview = page(() => import('./pages/overview.js'), 'Overview');
const Schemas = page(() => import('./pages/schemas.js'), 'Schemas');
const Submit = page(() => import('./pages/submit.js'), 'Submit');
const Event = page(() => import('./pages/event.js'), 'Event');
const Compatibility = page(() => import('./pages/compatibility.js'), 'Compatibility');
const Architecture = page(() => import('./pages/architecture.js'), 'Architecture');
const Impact = page(() => import('./pages/impact.js'), 'Impact');
const Services = page(() => import('./pages/services.js'), 'Services');
const Service = page(() => import('./pages/services.js'), 'Service');
const Governance = page(() => import('./pages/governance.js'), 'Governance');
const Settings = page(() => import('./pages/settings.js'), 'Settings');

const SECTIONS = [
  ['/', 'Overview', LayoutDashboard],
  ['/schemas', 'Schemas', Boxes],
  ['/compatibility', 'Compatibility', GitCompare],
  ['/architecture', 'Architecture', Network],
  ['/impact', 'Impact analysis', Radar],
  ['/services', 'Services', Waypoints],
  ['/governance', 'Governance', Scale],
  ['/settings', 'Settings', Settings2],
] as const;

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<ReturnType<typeof toError> | null>(null);
  const [isOpening, setOpening] = useState(savedKey.read() !== null);

  const signIn = async (key: string): Promise<void> => {
    setError(null);
    setOpening(true);
    try {
      const client = createClient(key);
      const me = await client.organisation.me();
      savedKey.write(key);
      queryClient.clear();
      setSession({
        client,
        me,
        can: (permission) => me.permissions.includes(permission),
        signOut: () => {
          savedKey.clear();
          queryClient.clear();
          setSession(null);
        },
      });
    } catch (problem) {
      const failure = toError(problem);
      // A key that could not be checked because the server was away is still worth keeping.
      if (failure.code === 'UNAUTHENTICATED') savedKey.clear();
      setError(failure);
    }
    setOpening(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the page is opened
  useEffect(() => {
    const key = savedKey.read();
    if (key) void signIn(key);
  }, []);

  // A key can be revoked while the page is open.
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe(({ query }) => {
        const problem = query.state.error;
        if (problem && toError(problem).code === 'UNAUTHENTICATED') {
          savedKey.clear();
          setSession(null);
          setError(toError(problem));
        }
      }),
    [],
  );

  if (!session) return <SignIn onSubmit={signIn} isBusy={isOpening} error={error} />;
  return (
    <SessionContext value={session}>
      <Frame />
    </SessionContext>
  );
}

function SignIn({
  onSubmit,
  isBusy,
  error,
}: {
  onSubmit: (key: string) => void;
  isBusy: boolean;
  error: ReturnType<typeof toError> | null;
}) {
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    onSubmit(String(new FormData(event.currentTarget).get('key')).trim());
  };
  return (
    <main className="signin">
      <form onSubmit={submit}>
        <span className="brand" style={{ padding: 0 }}>
          <img src="/icon.svg" alt="" />
          EventSchema
        </span>
        <div className="tight">
          <h1>Open your registry</h1>
          <p className="muted">
            Sign in with an API key of your organisation. The key decides what you can see and change.
          </p>
        </div>
        <Field label="API key" hint="Kept until you close this tab. It is only sent to this server.">
          <Input name="key" type="password" required autoFocus placeholder="esk_…" />
        </Field>
        {error && <ErrorNote error={error} />}
        <Button type="submit" kind="primary" disabled={isBusy}>
          <KeyRound size={15} aria-hidden />
          {isBusy ? 'Checking…' : 'Sign in'}
        </Button>
      </form>
    </main>
  );
}

function Frame() {
  const { me, signOut } = useSession();
  const [isSearching, setSearching] = useState(false);
  const [theme, setTheme] = useState<Theme>(savedTheme());
  const pending = useLoad(['overview', 30], (c) => c.organisation.overview(30)).data?.pendingApprovals ?? 0;
  const { pathname } = useLocation();

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page starts at its top
  useEffect(() => {
    // The braces matter: browsers now return a promise here, which React would take for a clean-up.
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className="frame">
      <header className="rail">
        <NavLink to="/" className="brand">
          <img src="/icon.svg" alt="" />
          EventSchema
        </NavLink>
        <Button onClick={() => setSearching(true)} style={{ justifyContent: 'flex-start', fontWeight: 400 }}>
          <Search size={14} aria-hidden />
          <span className="grow muted" style={{ textAlign: 'left' }}>
            Find an event
          </span>
          <kbd>Ctrl K</kbd>
        </Button>
        <nav aria-label="Main">
          {SECTIONS.map(([to, label, Icon]) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                isActive || (to === '/schemas' && pathname.startsWith('/events')) ? 'active' : ''
              }
            >
              <Icon size={16} aria-hidden />
              {label}
              {to === '/governance' && pending > 0 && (
                <span className="count" title="Versions waiting for approval">
                  {pending}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
        <footer>
          <div>
            <strong>{me.organisation.name}</strong>
            <div>
              {me.actor.name}, {me.role}
            </div>
          </div>
          <div className="row">
            <select
              className="input"
              aria-label="Theme"
              style={{ width: 'auto', minHeight: 28, padding: '2px 6px' }}
              value={theme}
              onChange={(event) => {
                const next = event.target.value as Theme;
                applyTheme(next);
                setTheme(next);
              }}
            >
              <option value="system">Auto</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
            <Button kind="quiet" onClick={signOut}>
              Sign out
            </Button>
          </div>
        </footer>
      </header>
      <main>
        <Boundary key={pathname}>
          <Suspense fallback={<p className="muted small">Loading…</p>}>
            <Routes>
              <Route path="/" element={<Overview />} />
              <Route path="/schemas" element={<Schemas />} />
              <Route path="/schemas/new" element={<Submit />} />
              <Route path="/events/:namespace/:name" element={<Event />} />
              <Route path="/events/:namespace/:name/new-version" element={<Submit />} />
              <Route path="/compatibility" element={<Compatibility />} />
              <Route path="/architecture" element={<Architecture />} />
              <Route path="/impact" element={<Impact />} />
              <Route path="/services" element={<Services />} />
              <Route path="/services/:name" element={<Service />} />
              <Route path="/governance" element={<Governance />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/events" element={<Navigate to="/schemas" replace />} />
              <Route path="*" element={<Empty title="This page does not exist" />} />
            </Routes>
          </Suspense>
        </Boundary>
      </main>
      {isSearching && <SearchDialog onClose={() => setSearching(false)} />}
    </div>
  );
}

/** Keeps the navigation usable when a page fails, for example because it was updated on the server. */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }
  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <Empty title="This page could not be shown">
        <span>{this.state.error.message}</span>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </Empty>
    );
  }
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const results =
    useLoad(['search', text], (c) => c.schemas.list({ limit: 12, ...(text ? { text } : {}) })).data?.data ??
    [];
  const open = (index: number): void => {
    const schema = results[index];
    if (!schema) return;
    onClose();
    navigate(eventPath(schema));
  };
  return (
    <Dialog title="Find an event" onClose={onClose} bare>
      <input
        type="search"
        autoFocus
        placeholder="Name, namespace, owner or tag"
        aria-label="Name, namespace, owner or tag"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (step) {
            event.preventDefault();
            setActive((now) => Math.min(results.length - 1, Math.max(0, now + step)));
          }
          if (event.key === 'Enter') open(active);
        }}
      />
      <ul>
        {results.map((schema, index) => (
          <li key={schema.id}>
            <a
              href={eventPath(schema)}
              className={index === active ? 'on' : ''}
              onClick={(event) => {
                event.preventDefault();
                open(index);
              }}
            >
              <span className="mono grow">{shortRef(schema)}</span>
              <span className="muted small">{schema.owner ?? 'no owner'}</span>
            </a>
          </li>
        ))}
        {results.length === 0 && <li className="empty">No event matches “{text}”.</li>}
      </ul>
    </Dialog>
  );
}
