import daliLijiang from '../src/assets/route-covers/dali-lijiang.png';
import westernSichuan from '../src/assets/route-covers/western-sichuan.png';
import tengchong from '../src/assets/route-covers/tengchong.png';

const covers = new Map([
  ['云南大理丽江5日沉浸风情游', daliLijiang],
  ['川西川藏南线7日越野风光自驾', westernSichuan],
  ['云南腾冲银杏村4日温泉养生游', tengchong]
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
