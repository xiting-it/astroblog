import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { loadConfig } from '../lib/config';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export const GET: APIRoute = async ({ site }) => {
  const config = loadConfig();
  const baseUrl = (site?.toString() || 'https://blog.xiting3.xyz').replace(/\/+$/, '');

  const posts = (await getCollection('blog'))
    .filter((post) => post.data.draft !== true)
    .sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());

  const itemsXml = posts
    .map((post) => {
      const link = `${baseUrl}/blog/${encodeURI(post.id)}/`;
      const title = escapeXml(post.data.title);
      const desc = escapeXml(post.data.description || post.data.title);
      const pubDate = post.data.pubDate.toUTCString();
      const category = post.data.category ? `\n      <category>${escapeXml(post.data.category)}</category>` : '';
      return `    <item>
      <title>${title}</title>
      <link>${link}</link>
      <guid isPermaLink="true">${link}</guid>
      <description>${desc}</description>
      <pubDate>${pubDate}</pubDate>${category}
    </item>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(config.site.title)}</title>
    <link>${baseUrl}/home</link>
    <description>${escapeXml(config.site.description)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${baseUrl}/rss.xml" rel="self" type="application/rss+xml" />
${itemsXml}
  </channel>
</rss>
`;

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
