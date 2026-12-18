import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../../scripts/generate-digest';
import { parseDigestMarkdown } from '../../scripts/lib/digest-tts-script';
import { checkNewsletterGuidelines } from './newsletter-guidelines';
import matter from 'gray-matter';

const cite = (n: number) => ({ sourceTitle: `Source ${n}`, sourceUrl: `https://example.com/${n}`, relatedSourceUrls: [] });
const digest = {
  hook: 'Costs fall, control moves',
  description: 'Cheaper multimodal work, shared desktops, and a fight over open weights.',
  intro: 'Labs now compete on what a task costs and who holds the weights.',
  stories: [
    { developmentId: 1, headline: 'Lead story', summary: 'Lead sentence one. Lead sentence two.', whyItMatters: '', tag: 'models', ...cite(1) },
    { developmentId: 2, headline: 'Standard story', summary: 'Standard summary.', whyItMatters: 'A distinct consequence.', tag: 'agents', ...cite(2) },
  ],
  quickHits: [
    { developmentId: 3, text: '**Mistral 5 Nano and Flash**: two smaller tiers.', ...cite(3) },
    { developmentId: 4, text: '**DeepSeek v4.1-Flash**: a new API model.', ...cite(4) },
  ],
};

describe('varied issue shape', () => {
  const markdown = renderMarkdown(digest, 28, new Date('2026-12-18T07:00:00Z'));

  it('renders a lead without a why-it-matters label, keeps it where it adds something, and lists quick hits', () => {
    expect(markdown).toContain('## Lead story\n\nLead sentence one. Lead sentence two. ([Source 1](https://example.com/1))');
    expect(markdown).toContain('**Why it matters:** A distinct consequence. ([Source 2](https://example.com/2))');
    expect(markdown.match(/\*\*Why it matters:\*\*/g)).toHaveLength(1);
    expect(markdown).toContain('## Quick hits\n\n- **Mistral 5 Nano and Flash**: two smaller tiers. ([Source 3](https://example.com/3))\n- **DeepSeek');
  });

  it('cites quick-hit sources in frontmatter and counts the quick-hits section as one story', () => {
    const { data, content } = matter(markdown);
    expect(data.sources.map((s: { url: string }) => s.url)).toEqual([1, 2, 3, 4].map(n => `https://example.com/${n}`));
    expect(checkNewsletterGuidelines({ body: content }).storyCount).toBe(3);
  });

  it('omits the quick-hits section when there are none', () => {
    expect(renderMarkdown({ ...digest, quickHits: [] }, 28, new Date())).not.toContain('Quick hits');
  });

  it('parses every shape for audio without reading link markup aloud', () => {
    const parsed = parseDigestMarkdown(markdown);
    expect(parsed.stories[0]).toMatchObject({ headline: 'Lead story', summary: 'Lead sentence one. Lead sentence two.', whyItMatters: '', sourceTitle: 'Source 1' });
    expect(parsed.stories[1]).toMatchObject({ whyItMatters: 'A distinct consequence.', sourceUrl: 'https://example.com/2' });
    expect(parsed.stories[2]).toMatchObject({
      headline: 'Quick hits',
      summary: '**Mistral 5 Nano and Flash**: two smaller tiers. **DeepSeek v4.1-Flash**: a new API model.',
    });
  });
});
