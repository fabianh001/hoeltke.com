import { z } from 'zod';
import type { RankedCandidate } from './digest-traction.js';
import {
  NEWSLETTER_MAX_FULL_STORIES,
  NEWSLETTER_MAX_PER_CATEGORY,
  NEWSLETTER_MAX_QUICK_HITS,
} from '../../src/lib/newsletter-guidelines.js';

export const CATEGORIES = ['release', 'research', 'agents', 'infra', 'policy', 'business', 'security', 'culture'] as const;
export type Category = typeof CATEGORIES[number];

export const ClassificationSchema = z.object({
  groups: z.array(z.object({
    candidateIds: z.array(z.number().int()),
    primaryCandidateId: z.number().int(),
    eligible: z.boolean(),
    reason: z.string(),
    // What kind of development this is; drives the per-category cap.
    category: z.enum(CATEGORIES),
    // "brief": the evidence supports one factual line (e.g. a model name with no
    // pricing, benchmarks or details). Briefs become quick hits, never full stories.
    substance: z.enum(['full', 'brief']),
  })),
});
export type ClassifiedGroup = z.infer<typeof ClassificationSchema>['groups'][number];

export interface Development {
  id: number;
  primary: RankedCandidate;
  members: RankedCandidate[];
  score: number;
  eligible: boolean;
  reason: string;
  category: Category;
  substance: 'full' | 'brief';
}

export interface SelectionLimits {
  maxFull: number;
  maxQuickHits: number;
  maxPerCategory: number;
}

const DEFAULT_LIMITS: SelectionLimits = {
  maxFull: NEWSLETTER_MAX_FULL_STORIES,
  maxQuickHits: NEWSLETTER_MAX_QUICK_HITS,
  maxPerCategory: NEWSLETTER_MAX_PER_CATEGORY,
};

/**
 * Require a complete classification, then fill full-story slots by traction
 * under a per-category cap. Brief developments, and full ones that lose their
 * slot to the cap, become quick hits so a release-heavy week still mentions
 * what shipped without turning every section into a launch recap.
 */
export function selectDevelopments(items: RankedCandidate[], groups: ClassifiedGroup[], limits: SelectionLimits = DEFAULT_LIMITS) {
  const seen = new Set<number>();
  const developments: Development[] = groups.map((group, index) => {
    if (!group.candidateIds.length) throw new Error('Classification contains an empty group');
    if (!group.reason.trim()) throw new Error('Every classification group needs a reason');
    if (!group.candidateIds.includes(group.primaryCandidateId)) throw new Error('Classification primary must be a group member');
    const members = group.candidateIds.map(id => {
      if (!Number.isInteger(id) || id < 1 || id > items.length) throw new Error(`Classification cites unknown candidate ${id}`);
      if (seen.has(id)) throw new Error(`Candidate ${id} appears in more than one group`);
      seen.add(id);
      return items[id - 1];
    });
    return {
      id: index + 1,
      primary: items[group.primaryCandidateId - 1],
      members,
      score: Math.max(...members.map(item => item.tractionScore)),
      eligible: group.eligible,
      reason: group.reason,
      category: group.category,
      substance: group.substance,
    };
  });
  const omitted = items.map((_, index) => index + 1).filter(id => !seen.has(id));
  if (omitted.length) throw new Error(`Classification omitted candidate(s): ${omitted.join(', ')}`);

  // Stable ties retain the classifier's editorial ordering, including when an
  // HN outage leaves every candidate unmeasured. Never sum related coverage.
  const ranked = developments.sort((a, b) => b.score - a.score || a.id - b.id);
  const selected: Development[] = [];
  const quickHits: Development[] = [];
  const perCategory = new Map<Category, number>();
  const statusById = new Map<number, string>();
  for (const group of ranked) {
    if (!group.eligible) { statusById.set(group.id, 'excluded'); continue; }
    const used = perCategory.get(group.category) ?? 0;
    if (group.substance === 'full' && selected.length < limits.maxFull && used < limits.maxPerCategory) {
      selected.push(group);
      perCategory.set(group.category, used + 1);
      statusById.set(group.id, 'selected');
    } else if (quickHits.length < limits.maxQuickHits) {
      quickHits.push(group);
      statusById.set(group.id, group.substance === 'brief' ? 'quick-hit' : 'quick-hit-capped');
    } else {
      statusById.set(group.id, 'below-cutoff');
    }
  }
  // A week of nothing but briefs still needs a lead: promote the strongest one.
  if (!selected.length && quickHits.length) {
    const lead = quickHits.shift()!;
    selected.push(lead);
    statusById.set(lead.id, 'selected');
    const next = ranked.find(group => statusById.get(group.id) === 'below-cutoff');
    if (next) { quickHits.push(next); statusById.set(next.id, 'quick-hit'); }
  }
  const audit = ranked.map(group => ({
    id: group.id, title: group.primary.title, sourceUrl: group.primary.url,
    memberUrls: group.members.map(item => item.url), score: group.score,
    eligible: group.eligible, reason: group.reason,
    category: group.category, substance: group.substance,
    status: statusById.get(group.id)!,
  }));
  return { selected, quickHits, audit };
}
