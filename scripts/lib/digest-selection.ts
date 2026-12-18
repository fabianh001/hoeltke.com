import { z } from 'zod';
import type { RankedCandidate } from './digest-traction.js';
import { NEWSLETTER_MAX_PER_CATEGORY, NEWSLETTER_MAX_STORIES } from '../../src/lib/newsletter-guidelines.js';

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
    // "brief": the evidence supports little more than a name (e.g. a model with no
    // pricing, benchmarks or details). Briefs only run when nothing else qualifies.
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
  maxStories: number;
  maxPerCategory: number;
}

const DEFAULT_LIMITS: SelectionLimits = {
  maxStories: NEWSLETTER_MAX_STORIES,
  maxPerCategory: NEWSLETTER_MAX_PER_CATEGORY,
};

/**
 * Require a complete classification, then fill story slots by traction under a
 * per-category cap, so one kind of news (usually model releases) can't take the
 * whole issue. Brief developments — little more than a name — are skipped.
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
  const perCategory = new Map<Category, number>();
  const statusById = new Map<number, string>();
  for (const group of ranked) {
    const used = perCategory.get(group.category) ?? 0;
    if (!group.eligible) statusById.set(group.id, 'excluded');
    else if (group.substance === 'brief') statusById.set(group.id, 'brief');
    else if (selected.length >= limits.maxStories) statusById.set(group.id, 'below-cutoff');
    else if (used >= limits.maxPerCategory) statusById.set(group.id, 'category-cap');
    else {
      selected.push(group);
      perCategory.set(group.category, used + 1);
      statusById.set(group.id, 'selected');
    }
  }
  // A week with no full story still gets an issue: run the strongest eligible one.
  if (!selected.length) {
    const lead = ranked.find(group => group.eligible);
    if (lead) { selected.push(lead); statusById.set(lead.id, 'selected'); }
  }
  const audit = ranked.map(group => ({
    id: group.id, title: group.primary.title, sourceUrl: group.primary.url,
    memberUrls: group.members.map(item => item.url), score: group.score,
    eligible: group.eligible, reason: group.reason,
    category: group.category, substance: group.substance,
    status: statusById.get(group.id)!,
  }));
  return { selected, audit };
}
