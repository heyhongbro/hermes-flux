/**
 * Shared minimal React 19 hook driver for UI unit tests (zero DOM / JSDOM dependency).
 * (packages/ui/__tests__/helpers/hookDriver.mjs)
 */

import React from 'react';

export function createHookDriver() {
  const slots = new Map();
  let pendingEffects = [];

  function resolve(node, key = 'root') {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
    const elType = node.type;
    if (typeof elType === 'symbol') {
      return {
        ...node,
        props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) },
      };
    }
    if (
      elType &&
      typeof elType === 'object' &&
      (elType.$$typeof === Symbol.for('react.provider') || elType.$$typeof === Symbol.for('react.context'))
    ) {
      const ctx = elType._context ?? elType;
      const prevVal = ctx._currentValue;
      ctx._currentValue = node.props?.value;
      try {
        return {
          ...node,
          props: { ...node.props, children: resolve(node.props?.children, `${key}.ctx`) },
        };
      } finally {
        ctx._currentValue = prevVal;
      }
    }
    const innerType = elType?.$$typeof === Symbol.for('react.memo') ? elType.type : elType;
    const compFn =
      innerType?.$$typeof === Symbol.for('react.forward_ref')
        ? (p) => innerType.render(p, p.ref ?? node.ref ?? null)
        : typeof innerType === 'function'
          ? innerType
          : null;
    if (compFn) {
      let slot = slots.get(key);
      if (!slot) {
        slot = { states: [], refs: [], memos: [], effects: [] };
        slots.set(key, slot);
      }
      let sIdx = 0;
      let rIdx = 0;
      let mIdx = 0;
      let eIdx = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      const scheduleEffect = (fn, deps) => {
        const idx = eIdx++;
        if (idx >= slot.effects.length) {
          slot.effects.push({ deps, cleanup: undefined, hasRun: false });
        }
        const entry = slot.effects[idx];
        const changed =
          !entry.hasRun ||
          deps === undefined ||
          entry.deps === undefined ||
          deps.length !== entry.deps.length ||
          deps.some((d, i) => !Object.is(d, entry.deps[i]));
        if (changed) {
          pendingEffects.push(() => {
            if (typeof entry.cleanup === 'function') entry.cleanup();
            entry.deps = deps;
            entry.hasRun = true;
            entry.cleanup = fn();
          });
        }
      };
      internals.H = {
        useState(init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) {
            slot.states.push(typeof init === 'function' ? init() : init);
          }
          return [
            slot.states[idx],
            (n) => {
              slot.states[idx] = typeof n === 'function' ? n(slot.states[idx]) : n;
            },
          ];
        },
        useReducer(r, i, init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(init ? init(i) : i);
          return [
            slot.states[idx],
            (a) => {
              slot.states[idx] = r(slot.states[idx], a);
            },
          ];
        },
        useRef(init) {
          const idx = rIdx++;
          if (idx >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[idx];
        },
        useMemo(f, d) {
          const idx = mIdx++;
          if (
            idx >= slot.memos.length ||
            !d ||
            !slot.memos[idx].deps ||
            d.some((x, i) => !Object.is(x, slot.memos[idx].deps[i]))
          ) {
            slot.memos[idx] = { value: f(), deps: d };
          }
          return slot.memos[idx].value;
        },
        useCallback(cb, d) {
          const idx = mIdx++;
          if (
            idx >= slot.memos.length ||
            !d ||
            !slot.memos[idx].deps ||
            d.some((x, i) => !Object.is(x, slot.memos[idx].deps[i]))
          ) {
            slot.memos[idx] = { value: cb, deps: d };
          }
          return slot.memos[idx].value;
        },
        useEffect: scheduleEffect,
        useLayoutEffect: scheduleEffect,
        useInsertionEffect: scheduleEffect,
        useImperativeHandle() {},
        useTransition: () => [false, (fn) => fn()],
        useDeferredValue: (v) => v,
        use: (u) => u?._currentValue,
        useDebugValue() {},
        useId: () => `id-${key}`,
        useContext: (c) => c?._currentValue,
        useSyncExternalStore: (_sub, getSnapshot) => getSnapshot(),
      };
      try {
        return resolve(compFn(node.props), `${key}.${compFn.name || 'fn'}`);
      } finally {
        internals.H = prevH;
      }
    }
    if (node.props && 'children' in node.props) {
      return {
        ...node,
        props: { ...node.props, children: resolve(node.props.children, `${key}.${String(elType)}`) },
      };
    }
    return node;
  }

  function findByProp(tree, propName, propValue) {
    if (!tree || typeof tree !== 'object') return null;
    if (Array.isArray(tree)) {
      for (const item of tree) {
        const hit = findByProp(item, propName, propValue);
        if (hit) return hit;
      }
      return null;
    }
    if (tree.props?.[propName] === propValue) return tree;
    return findByProp(tree.props?.children, propName, propValue);
  }

  function findAllByProp(tree, propName, propValue, acc = []) {
    if (!tree || typeof tree !== 'object') return acc;
    if (Array.isArray(tree)) {
      for (const item of tree) findAllByProp(item, propName, propValue, acc);
      return acc;
    }
    if (tree.props?.[propName] === propValue) acc.push(tree);
    findAllByProp(tree.props?.children, propName, propValue, acc);
    return acc;
  }

  function findByTestId(tree, id) {
    return findByProp(tree, 'data-testid', id);
  }

  function findByType(tree, typeName) {
    if (!tree || typeof tree !== 'object') return null;
    if (Array.isArray(tree)) {
      for (const item of tree) {
        const hit = findByType(item, typeName);
        if (hit) return hit;
      }
      return null;
    }
    if (tree.type === typeName) return tree;
    return findByType(tree.props?.children, typeName);
  }

  function collectText(tree) {
    if (tree == null || typeof tree === 'boolean') return '';
    if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
    if (Array.isArray(tree)) return tree.map(collectText).join(' ');
    if (typeof tree === 'object' && tree.props) return collectText(tree.props.children);
    return '';
  }

  return {
    render(el) {
      pendingEffects = [];
      const tree = resolve(el);
      const run = pendingEffects;
      pendingEffects = [];
      for (const fn of run) fn();
      return tree;
    },
    findByProp,
    findAllByProp,
    findByTestId,
    findByType,
    collectText,
  };
}
