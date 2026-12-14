import { getBook, getRules } from './data.js';
import { searchCorpus } from './search.js';

const STOP_WORDS = new Set(['患者', '症状', '证候', '现在', '目前', '伴有', '出现', '感觉', '比较', '明显', '一点', '有点', '以及', '而且', '但是']);

function matchChannels(input, channels) {
  return channels.map((channel) => {
    const matched = channel.keywords.filter((keyword) => input.includes(keyword));
    const longMatches = matched.filter((keyword) => keyword.length >= 3).length;
    const explicit = input.includes(`${channel.name}病`) || input.includes(channel.definition);
    return {
      ...channel,
      matched,
      score: matched.reduce((sum, keyword) => sum + Math.min(keyword.length, 4), 0) + longMatches + (explicit ? 8 : 0),
    };
  }).filter((channel) => channel.score > 0).sort((a, b) => b.score - a.score);
}

function matchTranslations(input, translations) {
  return translations.filter((item) => input.includes(item.framework) || input.includes(item.stage) || input.includes(item.channel));
}

function matchRemedies(input, remedies) {
  return remedies.map((remedy) => {
    const matchedGroups = remedy.groups.map((group) => {
      const herbs = group.herbs.filter((herb) => input.includes(herb));
      const purposeMatched = input.includes(remedy.category) || input.includes(group.purpose);
      return { ...group, matchedHerbs: herbs, purposeMatched };
    }).filter((group) => group.matchedHerbs.length || group.purposeMatched);
    return { ...remedy, matchedGroups };
  }).filter((remedy) => remedy.matchedGroups.length);
}

export async function analyzeSymptoms(rawInput) {
  const input = rawInput.replace(/\s+/g, '').trim();
  if (input.length < 2) throw new Error('请输入至少 2 个字的症状或证候描述。');
  const rules = await getRules();
  const channels = matchChannels(input, rules.channels);
  const translations = matchTranslations(input, rules.translations);
  const directRemedies = matchRemedies(input, rules.remedies);
  const remedyNames = new Set(directRemedies.map((item) => item.category));
  for (const channel of channels.slice(0, 3)) {
    for (const name of channel.remedyCategories) remedyNames.add(name);
  }
  const remedies = rules.remedies.filter((item) => remedyNames.has(item.category));

  const keywords = [...new Set(channels.flatMap((channel) => channel.matched))]
    .filter((word) => !STOP_WORDS.has(word))
    .sort((a, b) => b.length - a.length);
  const citationQuery = keywords.slice(0, 2).join(' ') || channels[0]?.matched[0] || input.slice(0, 12);
  const citations = await searchCorpus(citationQuery, 'all', 24);
  const preferred = citations.results.sort((a, b) => {
    const aClassic = ['伤寒论', '金匮要略', '温热论', '温病条辨'].includes(a.bookTitle) ? 1 : 0;
    const bClassic = ['伤寒论', '金匮要略', '温热论', '温病条辨'].includes(b.bookTitle) ? 1 : 0;
    return bClassic - aClassic || b.score - a.score;
  }).slice(0, 10);

  let shanghan = null;
  if (channels.length) {
    shanghan = await getBook('shanghan-lun');
    for (const channel of channels) {
      if (channel.reference) channel.reference.bookTitle = shanghan.title;
    }
  }
  return { channels, translations, directRemedies, remedies, citations: preferred, citationQuery, disclaimer: rules.disclaimer };
}
