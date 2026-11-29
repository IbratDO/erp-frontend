/**
 * What an Operations viewer sees, and the descriptions under the role picker.
 *
 * The mirror of `test_operations_viewer_role` on the server, and both halves are needed for
 * different reasons: the server is what actually refuses, and this is what stops a menu item
 * appearing for somebody who would then be told 403 by a page they were invited to open.
 *
 * The landing path is the half most likely to break unnoticed. This role has no `dashboard.view`,
 * so `getDefaultHomePath` must not hand it `/dashboard` — that would put every login on a page
 * the API refuses, which reads as "the account is broken" rather than "the account has three
 * pages".
 */
import {
  canAccessRoute,
  filterMenuItems,
  getDefaultHomePath,
  hasPermission,
  roleDescription,
  roleName,
  ROLE_VISIBLE_MENU_PATHS,
  ROUTE_PERMISSIONS,
} from './permissions';

import uz from '../locales/uz/common.json';
import ru from '../locales/ru/common.json';
import en from '../locales/en/common.json';

/** Exactly what the server grants this role. Asserted there, mirrored here. */
const opsViewer = {
  username: 'ops_viewer_1',
  role_code: 'operations_viewer',
  permissions: ['orders.view', 'inventory.view', 'sales.view', 'sales.view_all'],
};

const THE_THREE = ['/inventory/products', '/sales', '/orders'];

/**
 * Every path the sidebar actually offers, **flattened through the dropdown groups**.
 *
 * ⚠️ A group item carries no `path` of its own — Ombor is `isDropdown` with its pages in
 * `subItems`, so reading `item.path` across the menu yields `undefined` for the group and misses
 * `/inventory/products` entirely. The first version of this test did exactly that and reported
 * the page as absent when it was there. *What the reader can click is the leaves, so that is what
 * a menu assertion has to look at.*
 */
const menuPaths = (user) => filterMenuItems(user).flatMap(
  (item) => (item.subItems && item.subItems.length
    ? item.subItems.map((sub) => sub.path)
    : [item.path]),
);

describe('the gates match the server', () => {
  it.each(THE_THREE)('%s asks for a code the role holds', (path) => {
    // If these disagree the page loads for someone the API then refuses, or the other way round.
    const code = ROUTE_PERMISSIONS[path];
    expect(code).toBeTruthy();
    expect(hasPermission(opsViewer, code)).toBe(true);
  });
});

describe('the sidebar', () => {
  it('offers exactly the three pages the owner named, plus the password page', () => {
    // An exact set, so a page added to this role later has to be decided on purpose. The password
    // page is here because the account never reaches the Users tab — without it nobody but an
    // Admin could ever change its password.
    expect(new Set(menuPaths(opsViewer)))
      .toEqual(new Set([...THE_THREE, '/change-password']));
  });

  it('opens the Ombor group with one child and not Qadoqlar', () => {
    // Measured: the group comes back carrying `subItems: ['/inventory/products']`. Offering the
    // packages page would be a menu item leading straight to a 403.
    const ombor = filterMenuItems(opsViewer).find((i) => i.subItems && i.subItems.length);
    expect(ombor.subItems.map((s) => s.path)).toEqual(['/inventory/products']);
    expect(menuPaths(opsViewer)).not.toContain('/inventory/packages');
  });

  it('offers no money page', () => {
    for (const path of ['/balance-sheet', '/money-balance', '/finance', '/equity', '/users']) {
      expect(menuPaths(opsViewer)).not.toContain(path);
    }
  });

  it('lands somewhere it may actually open', () => {
    const home = getDefaultHomePath(opsViewer);
    expect(THE_THREE).toContain(home);
    expect(canAccessRoute(opsViewer, home)).toBe(true);
  });

  it('is refused the dashboard it has no code for', () => {
    expect(canAccessRoute(opsViewer, '/dashboard')).toBe(false);
  });
});

describe('the visible-path map mirrors the server', () => {
  it('names the three pages plus the password page', () => {
    // The password page is the one POST this role must still be able to send — it never reaches
    // the Users tab, so without it nobody but an Admin could change its password.
    expect(ROLE_VISIBLE_MENU_PATHS.operations_viewer).toEqual([
      ...THE_THREE, '/change-password',
    ]);
  });
});

describe('the role picker reads in the operator’s language', () => {
  const t = (key, opts) => {
    const [, path] = key.split(':');
    const value = path.split('.').reduce((acc, part) => (acc || {})[part], uz);
    return value || (opts && opts.defaultValue) || '';
  };

  it('shows the translated name, not the server’s English one', () => {
    // The translations have existed since the roles did; nothing read them for this list, so an
    // Uzbek form offered "Purchasing Agent".
    expect(roleName({ code: 'purchasing_agent', name: 'Purchasing Agent' }, t))
      .toBe('Xarid agenti');
  });

  it('falls back to the server name for a role with no translation yet', () => {
    // A role seeded before its string exists should read as something rather than blank.
    expect(roleName({ code: 'brand_new', name: 'Brand new' }, t)).toBe('Brand new');
  });

  it('gives a description for the new role', () => {
    expect(roleDescription({ code: 'operations_viewer' }, t)).toContain('Ombor');
  });

  it('returns nothing rather than English when a description is missing', () => {
    // A blank line is better than an English sentence in an Uzbek form.
    expect(roleDescription({ code: 'brand_new', description: 'Dev prose' }, t)).toBe('');
  });

  it('survives a missing role or a missing translator', () => {
    expect(roleName(null, t)).toBe('');
    expect(roleDescription(null, t)).toBe('');
    expect(roleDescription({ code: 'operations_viewer' }, null)).toBe('');
  });
});

describe('every role that can be offered has a description', () => {
  /**
   * ⚠️ **The guard that makes the feature complete rather than started.**
   *
   * `roleDescription` returns `''` for a role it has no string for, and the picker then shows a
   * blank line — which looks like a bug rather than an absence. So every role named in `roles`
   * must also be named in `roleDescriptions`, in **all three** languages. A role added later
   * fails this until somebody writes its sentence.
   */
  it.each([['uz', uz], ['ru', ru], ['en', en]])(
    '%s has one for each of the 12 roles', (lang, bundle) => {
      expect(Object.keys(bundle.roleDescriptions).sort())
        .toEqual(Object.keys(bundle.roles).sort());
    },
  );

  it.each([['uz', uz], ['ru', ru], ['en', en]])(
    '%s leaves none of them empty', (lang, bundle) => {
      const blank = Object.entries(bundle.roleDescriptions)
        .filter(([, text]) => !String(text || '').trim())
        .map(([code]) => code);
      expect(blank).toEqual([]);
    },
  );

  it('the three languages describe the same set of roles', () => {
    const keys = (b) => Object.keys(b.roleDescriptions).sort();
    expect(keys(ru)).toEqual(keys(uz));
    expect(keys(en)).toEqual(keys(uz));
  });

  it('each description is a sentence, not a label', () => {
    // Short enough to sit under a select, long enough to say something. The point of the field is
    // that somebody assigning a role learns what it does.
    for (const [code, text] of Object.entries(uz.roleDescriptions)) {
      expect(text.length).toBeGreaterThan(20);
      expect(text.length).toBeLessThan(140);
      expect(text).toContain('—');
      expect(code).toBeTruthy();
    }
  });
});
