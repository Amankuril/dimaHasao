/*
 * react-router-dom's hooks on top of Expo Router, for page logic ported from
 * the web as-is (tools/extract-hook.js): `navigate(path, { state, replace })`,
 * `navigate(-1)`, `useParams()`, `useSearchParams()` and `useLocation()` with
 * `location.state` (kept in memory by food/utils/routeState.js).
 */
import { useCallback, useContext, useMemo, useState } from 'react';
import { Link, router, useLocalSearchParams, usePathname } from 'expo-router';
// The screen's own navigation object (undefined outside a screen). Deep import: expo-router vendors react-navigation
// and does not re-export the context.
import { NavigationContext } from 'expo-router/build/react-navigation/core';

export { Link };
import { readRouteState, stashRouteState } from '../food/utils/routeState';

const MAIN_TABS = new Set(['/food/user', '/food/user/takeaway', '/food/user/under-250', '/food/user/dining', '/food/user/profile', '/taxi/user', '/taxi/user/activity', '/taxi/user/support', '/taxi/user/profile', '/app']);

/** A web path as the app routes it. */
export function toAppPath(to) {
  let href = String(to || '').trim();
  if (!href) return '/app';
  if (/^https?:/i.test(href)) return href;
  if (!href.startsWith('/')) href = `/${href}`;
  const q = href.search(/[?#]/);
  let path = q >= 0 ? href.slice(0, q) : href;
  const rest = q >= 0 ? href.slice(q) : '';
  path = path.replace(/\/+$/, '') || '/';
  if (path === '/login' || path === '/user/auth/login' || path === '/food/user/auth/login') path = '/app/login';
  else if (path === '/' || path === '/food' || path === '/user' || path === '/food/user/home') path = '/food/user';
  else if (path.startsWith('/user/')) path = `/food${path}`;
  else if (path === '/takeaway' || path === '/dining' || path === '/under-250') path = `/food/user${path}`;
  return `${path}${rest}`;
}

const pathOnly = (href) => href.replace(/[?#].*$/, '');

export function navigateTo(to, options = {}) {
  if (typeof to === 'number') {
    if (to < 0) {
      if (router.canGoBack()) router.back();
      else router.replace('/food/user');
    }
    return;
  }
  const href = toAppPath(typeof to === 'object' && to ? `${to.pathname || ''}${to.search || ''}` : to);
  const path = pathOnly(href);
  if (options.state !== undefined) stashRouteState(path, options.state);
  // A main tab is already mounted under the stack: return to it, don't stack a copy. With `replace`, dismissTo also
  // drops the current screen when the tab is not in the stack yet; navigate() pushed the tab over it instead and the
  // screen left underneath (ride complete, searching) kept its timers and redirects running. Food tabs live in a
  // tab navigator, so they keep navigate().
  if (MAIN_TABS.has(path)) {
    if (options.replace && !path.startsWith('/food/')) router.dismissTo(href);
    else router.navigate(href);
  }
  else if (options.replace) router.replace(href);
  else router.push(href);
}

export function useNavigate() {
  return useCallback((to, options) => navigateTo(to, options), []);
}

export function useParams() {
  return useLocalSearchParams();
}

const flat = (params) => {
  const out = {};
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v == null) return;
    out[k] = Array.isArray(v) ? v.join('/') : String(v);
  });
  return out;
};

export function useLocation() {
  const navigation = useContext(NavigationContext);
  const pathname = usePathname();
  const params = useLocalSearchParams();
  const key = JSON.stringify(flat(params));
  const live = useMemo(() => {
    const search = new URLSearchParams(JSON.parse(key)).toString();
    return { pathname, search: search ? `?${search}` : '', hash: '', key: pathname, state: readRouteState(pathname) };
  }, [pathname, key]);
  // usePathname() follows the FOCUSED route, so a screen left mounted under another one used to read the top
  // screen's path and route state as its own. Ride screens then saw "no ride id" on every move and redirected
  // (ride-complete / searching -> taxi home, active trip -> driver home); the redirect could stack the target on top,
  // leave the stale screen mounted underneath, and fire again on the next move: the app was stuck on one screen.
  // A screen that is not focused keeps the location it last had while it was.
  // (State updated during render, React's derived-state pattern; a ref read in render trips the React Compiler.)
  const focused = !navigation || navigation.isFocused();
  const [own, setOwn] = useState(live);
  if (focused && own !== live) setOwn(live);
  return focused ? live : own;
}

export function useSearchParams() {
  const params = useLocalSearchParams();
  const key = JSON.stringify(flat(params));
  const searchParams = useMemo(() => new URLSearchParams(JSON.parse(key)), [key]);
  const setSearchParams = useCallback(
    (next) => {
      const current = new URLSearchParams(JSON.parse(key));
      const resolved = typeof next === 'function' ? next(current) : next;
      const target = resolved instanceof URLSearchParams ? resolved : new URLSearchParams(resolved || {});
      const update = {};
      current.forEach((_, k) => {
        if (!target.has(k)) update[k] = undefined;
      });
      target.forEach((v, k) => {
        update[k] = v;
      });
      router.setParams(update);
    },
    [key],
  );
  return [searchParams, setSearchParams];
}

/** react-router's POP / PUSH / REPLACE. The web reads it to restore scroll after "back"; the stack does that here. */
export function useNavigationType() {
  return 'PUSH';
}
