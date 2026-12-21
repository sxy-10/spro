const covers = new Map([
  ['云南大理丽江5日沉浸风情游', '/route-covers/dali-lijiang.png'],
  ['川西川藏南线7日越野风光自驾', '/route-covers/western-sichuan.png'],
  ['云南腾冲银杏村4日温泉养生游', '/route-covers/tengchong.png'],
  ['贵州荔波4天3晚', '/route-covers/guizhou-libo.webp'],
  ['贵州荔波黄果树4天3晚清凉游', '/route-covers/guizhou-huangguoshu.webp'],
  ['云南大理5天4晚', '/route-covers/yunnan-dali.webp'],
  ['西双版纳雨林4天3晚', '/route-covers/xishuangbanna-rainforest.webp'],
  ['丽江香格里拉6天5晚', '/route-covers/lijiang-shangri-la.webp']
]);

function routeTitleKey(title: string): string {
  return title.normalize('NFKC').replace(/\s+/g, '');
}

export function routeCover(title: string): string | undefined {
  return covers.get(routeTitleKey(title));
}

export function uniqueRoutes<Item>(items: Item[], titleOf: (item: Item) => string | undefined): Item[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const title = titleOf(item);
    if (!title) return true;
    const key = routeTitleKey(title);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
