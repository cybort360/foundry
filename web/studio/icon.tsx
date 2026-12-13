// Hugeicons in Studio's React views: the same icon data as src/core/icons.ts, rendered as elements.
import {createElement} from 'react';
import {ICONS, type IconName} from '../../src/core/icons.ts';

export function Icon({name}: {name: IconName}) {
  return <svg className="icon" viewBox="0 0 24 24" width="1em" height="1em" fill="none" aria-hidden="true" focusable="false">
    {ICONS[name].map(([tag, {key, ...attrs}]) => createElement(tag, {key, ...attrs}))}
  </svg>;
}
