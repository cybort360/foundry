// Specification v1: the v0.2 publication format. Frozen — published v1 records stay valid forever.
import * as z from 'zod/mini';
import {METRIC_IDS} from '../metrics.ts';
import type {MetricId} from '../types.ts';
import {choice, finiteNumber, list, text, THEMES} from './common.ts';

const metric = (name: string) => choice(METRIC_IDS as [MetricId, ...MetricId[]], name);

export const filterV1 = z.object({
  metric: metric('metric'),
  op: choice(['gte', 'lte', 'eq'], 'operator'),
  value: finiteNumber('threshold'),
}, {error: 'Invalid filters'});

export const widgetV1 = z.object({
  kind: choice(['metric', 'table', 'chart', 'text'], 'widget kind'),
  title: text('widget title', 80),
  metric: metric('widget metric'),
  operation: choice(['count', 'average', 'sum', 'max'], 'operation'),
}, {error: 'Invalid widgets'});

export const specV1 = z.object({
  type: choice(['foundry'], 'type'),
  title: text('title', 70),
  description: text('description', 300),
  author: text('author', 40),
  theme: choice(THEMES, 'theme'),
  source: choice(['coins', 'pools'], 'source'),
  filters: list(filterV1, 'filters', 6),
  widgets: list(widgetV1, 'widgets', 8).check(z.refine(w => w.length > 0, {error: 'Add at least one widget'})),
}, {error: 'Specification required'});

export type SpecV1 = z.output<typeof specV1>;
export type WidgetV1 = SpecV1['widgets'][number];
