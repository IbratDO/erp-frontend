/**
 * The role picker on Foydalanuvchilar: it renders, and it explains the role it offers.
 *
 * ⚠️ **This file exists because the panel had no render test and a crash passed 1921 of them.**
 *
 * Adding the role description, I put two lines at the top of the component that read `roles` and
 * `formData` — both declared below them as `useState`. That is a temporal-dead-zone
 * `ReferenceError`: **the page would have crashed on open.** The whole suite passed, because
 * nothing rendered this component; the production build's `no-use-before-define` was the only
 * thing that caught it.
 *
 * So the assertion that earns this file is the plain one — *it renders at all*. The rest is what
 * the owner asked for on 2026-11-29: a brief description for each role, in the operator's own
 * language.
 *
 * Rendered with `createRoot` and `act`, as `BusyForm.test.js` and the other component tests here
 * do; this project has no testing-library.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import uz from '../locales/uz/common.json';

/** The three roles the server would send, shaped as `RoleSerializer` sends them. */
const ROLES = [
  { id: 3, code: 'purchasing_agent', name: 'Purchasing Agent', description: 'Dev prose', level: 1 },
  { id: 7, code: 'operations_viewer', name: 'Operations viewer', description: 'Dev prose', level: 0 },
  { id: 9, code: 'brand_new', name: 'Brand new', description: 'Dev prose', level: 0 },
];

jest.mock('../utils/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() },
}));

jest.mock('../utils/fetchAllPages', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => true }),
}));

// The real namespaces, so the descriptions under test are the ones that ship. A `t` returning its
// own key would make every assertion below pass against an empty locale file.
jest.mock('../hooks/useAppTranslation', () => {
  const bundle = jest.requireActual('../locales/uz/common.json');
  const users = jest.requireActual('../locales/uz/users.json');
  return {
    __esModule: true,
    default: () => ({
      // ⚠️ **`defaultValue` is honoured, because the real `t` honours it and the code relies on
      // it.** `roleName` and `roleDescription` both ask with `{ defaultValue: '' }` and branch on
      // the empty string — that is how an untranslated role falls back to the server's name, and
      // how a missing description shows nothing rather than English prose. A mock that returns
      // the bare key instead makes every such lookup look successful, so the fallback is never
      // exercised and the test asserts a behaviour that cannot happen in the app.
      t: (key, opts) => {
        const bare = key.includes(':') ? key.split(':')[1] : key;
        const from = key.startsWith('common:') ? bundle : users;
        const found = bare.split('.').reduce((acc, p) => (acc || {})[p], from);
        if (found) return found;
        return opts && 'defaultValue' in opts ? opts.defaultValue : bare;
      },
    }),
  };
});

// The chrome. Each is tested on its own; here they would only add ways for this test to fail for
// reasons that are not about the role picker.
jest.mock('./Modal', () => ({ __esModule: true, default: ({ children }) => <div>{children}</div> }));
jest.mock('./PageTitle', () => ({ __esModule: true, default: () => <h1>Users</h1> }));
jest.mock('./ActionButton', () => ({
  __esModule: true,
  default: ({ children, ...rest }) => <button type="button" {...rest}>{children}</button>,
}));
jest.mock('./BusyForm', () => ({
  __esModule: true,
  default: ({ children, ...rest }) => <form {...rest}>{children}</form>,
  SubmitButton: ({ children }) => <button type="submit">{children}</button>,
}));

// eslint-disable-next-line import/first
import UserAccountsPanel from './UserAccountsPanel';
// eslint-disable-next-line import/first
import apiGetAll from '../utils/fetchAllPages';

let container;
let root;

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  // ⚠️ **`{ data: { results } }`, not a bare array.** `loadData` reads
  // `rolesRes.data.results || rolesRes.data`, so a mock resolving to the array itself makes
  // `.data` undefined — and the panel's own `try/catch` swallows the `TypeError`, leaving an
  // empty dropdown and no error anywhere. The first version of this mock did that and the
  // failure read as "the roles did not render" rather than "the mock is the wrong shape".
  apiGetAll.mockImplementation((url) => Promise.resolve({
    data: { results: String(url).includes('roles') ? ROLES : [] },
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const mount = async () => {
  await act(async () => {
    root.render(<UserAccountsPanel />);
  });
};

/** Open "new login", which is where the role picker lives. */
const openTheForm = async () => {
  const button = [...container.querySelectorAll('button')]
    .find((b) => /login|qo/i.test(b.textContent));
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

const pickRole = async (id) => {
  const select = container.querySelector('select');
  await act(async () => {
    select.value = String(id);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

describe('the panel renders', () => {
  test('it mounts without throwing', async () => {
    // **The assertion this file was written for.** A `ReferenceError` from reading state above
    // its own declaration fails here and nowhere else in the suite.
    await mount();
    expect(container.querySelector('h1')).not.toBeNull();
  });

  test('the role picker offers every role the server sent', async () => {
    await mount();
    await openTheForm();
    const select = container.querySelector('select');
    expect(select).not.toBeNull();
    // The blank prompt plus the three roles.
    expect(select.querySelectorAll('option')).toHaveLength(ROLES.length + 1);
  });
});

describe('the role names and descriptions', () => {
  test('a role reads by its translated name, not the server English', async () => {
    await mount();
    await openTheForm();
    const labels = [...container.querySelectorAll('option')].map((o) => o.textContent);
    expect(labels).toContain(uz.roles.purchasing_agent);
    expect(labels).not.toContain('Purchasing Agent');
  });

  test('choosing a role shows its description', async () => {
    await mount();
    await openTheForm();
    await pickRole(7);
    expect(container.textContent).toContain(uz.roleDescriptions.operations_viewer);
  });

  test('nothing is explained before a role is chosen', async () => {
    // The form must not open with a line of text explaining nothing.
    await mount();
    await openTheForm();
    expect(container.querySelector('.form-hint')).toBeNull();
  });

  test('an untranslated role shows its name and no English prose', async () => {
    // `brand_new` has no string in the locale, so it falls back to the server's name — and its
    // `description` ("Dev prose") must not leak onto an Uzbek form.
    await mount();
    await openTheForm();
    await pickRole(9);
    expect(container.textContent).toContain('Brand new');
    expect(container.textContent).not.toContain('Dev prose');
  });
});
