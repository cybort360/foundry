// Browser entry for /templates.js: FOUNDRY's first-party applications and templates as v3
// specifications, in URL order (/foundry/play/N), with their tier and guide.
import {originals, templates, type TemplateTier} from '../src/core/app/templates.ts';
import {parseSpecV3, type SpecV3} from '../src/core/app/spec.ts';

export const allTemplates: SpecV3[] = originals.map(parseSpecV3);
export const templateTiers: TemplateTier[] = templates.map(t => t.tier);
export const TIER_LABEL: Record<TemplateTier, string> = {release: 'Flagship application', secondary: 'Application · limited data', stretch: 'Template'};
