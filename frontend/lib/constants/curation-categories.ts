import { ALL_TAXONOMY, CurationTag } from './taxonomy';

export interface CurationCategory {
  id: string;
  name: string;
  icon?: string;
}

export const CURATION_CATEGORIES: CurationCategory[] = [
  { id: 'all', name: '전체' },
  { id: 'emotion', name: '마음·감정' },
  { id: 'social', name: '친구·사회성' },
  { id: 'nature_science', name: '자연·과학' },
  { id: 'art_imagination', name: '상상·이야기' },
  { id: 'special', name: '추천·수상작' },
];

export interface UnifiedCurationItem {
  id: number | string;
  subtitle: string;
  title: string;
  marketingTitle?: string;
  tag: string;
  slug: string;
  category: 'emotion' | 'social' | 'nature_science' | 'art_imagination' | 'special';
}

/**
 * 15자 이내 정갈한 마케팅 훅 타이틀 (말줄임 없이 임팩트 전달)
 */
export const MARKETING_HOOKS: Record<string, string> = {
  // 특수 기획
  '칼데콧': '세계가 인정한 칼데콧 수상작',
  'caldecott': '세계가 인정한 칼데콧 수상작',
  '어린이도서연구회': '독서 전문가 100인의 엄선작',
  'research-council': '독서 전문가 100인의 엄선작',
  '여름방학2026': '문해력 키우는 방학 필독서',
  'summer-vacation': '문해력 키우는 방학 필독서',
  '겨울방학2026': '서울시교육청 겨울방학 권장도서',
  'winter-vacation': '서울시교육청 겨울방학 권장도서',
  '교과서수록': '어휘력 쑥쑥 초등 교과서 수록',
  'textbook': '어휘력 쑥쑥 초등 교과서 수록',

  // 마음·정서
  '잠자리': '눕자마자 스르륵 꿀잠 그림책',
  '자존감': '기죽지 않는 단단한 자존감',
  '배려': '욕심 대신 따뜻한 양보와 배려',
  '생명존중': '작고 소중한 생명과 동물 친구',
  '가족사랑': '세상 가장 따뜻한 가족 사랑',
  '상실': '슬픔과 이별을 다독이는 위로',
  '용기': '겁 많은 아이의 씩씩한 용기',
  '우정': '처음 만난 친구와 나누는 우정',
  '정직': '거짓말 대신 솔직한 정직 마음',
  '나눔': '나눌수록 커지는 기쁨과 행복',
  '분노조절': '폭발하는 화를 다스리는 지혜',
  '질투': '샘내는 첫째를 위한 마음 처방',
  '두려움': '어두운 밤도 무섭지 않은 용기',
  '끈기': '포기하지 않는 끈기와 성취감',
  '위로': '속상한 아이 마음 안아주는 책',
  '행복': '매일매일 일상 속 감사의 행복',
  '용서': '먼저 손 내밀고 말하는 미안해',

  // 사회성·생활
  '적응': '낯가림 걱정 없는 유치원 적응',
  '사회성': '또래와 사이좋게 어울리는 법',
  '규칙': '공공장소 예절과 바른 약속',
  '다문화': '편견 없이 세상을 품는 시선',
  '진로': '내가 좋아하는 일과 미래 꿈',
  '경제': '떼쓰지 않는 현명한 소비 습관',
  '평화': '싸우지 않고 대화로 푸는 평화',
  '장애': '틀림이 아닌 다름을 품는 마음',
  '이웃': '반갑게 인사하는 다정한 이웃',
  '미디어': '스마트폰 내려놓고 책 펼치기',
  '생활습관': '스스로 씻는 깨끗한 생활 습관',
  '신체활동': '온몸 움직여 스트레스 날리기',

  // 자연·과학
  '인체': '머리부터 발끝까지 신비한 몸',
  '자연관찰': '살아 숨 쉬는 생생한 자연 관찰',
  '환경보호': '지구를 지키는 꼬마 환경지킴이',
  '과학원리': '호기심 폭발할 때 만나는 과학',
  '봄': '꽃피고 새싹 돋는 싱그러운 봄',
  '곤충': '꿈틀꿈틀 작은 곤충들의 세계',
  '우주': '은하계와 별빛 가득 우주 여행',
  '공룡': '거대한 공룡들의 신비한 세계',
  '바다': '고래와 함께 떠나는 심해 탐험',
  '날씨': '비와 눈, 신비로운 하늘 날씨',
  '인공지능': '로봇과 AI가 여는 신기한 미래',
  '수학': '놀이처럼 재미있어지는 첫 수학',
  '발명': '아이디어로 세상을 바꾼 발명',
  '인문지리': '한눈에 펼쳐지는 세계 지도',
  '동물도감': '동물원에 온 듯 생생한 도감',
  '여름': '푸른 파도와 시원한 여름 바다',
  '가을': '낙엽 밟으며 느끼는 따스한 가을',
  '겨울': '하얀 눈 내리는 날 포근한 겨울',
  '크리스마스': '산타를 기다리는 성탄절 그림책',
  '새해': '한 살 더 자라는 설레는 새해',

  // 상상·예술
  '우리문화': '슬기와 지혜가 깃든 우리 문화',
  '역사이야기': '타임머신 타고 떠나는 한국사',
  '전래동화': '할머니 무릎에서 듣던 옛이야기',
  '예술감성': '감수성과 색채 감각 깨우는 책',
  '연극': '온몸으로 표현하는 자신감 연극',
  '세계역사': '방구석에서 떠나는 세계사 여행',
  '명화': '모네와 고흐 미술관 명화 산책',
  '건축': '세계의 신기하고 튼튼한 건축물',
  '명절': '떡국부터 송편까지 정겨운 명절',
  '한글': '그림책으로 즐겁게 깨치는 한글',
  '글쓰기': '생각을 표현하는 창의적 글쓰기',
  '모험': '가슴 뛰는 씩씩한 모험 이야기',
  '판타지': '문 열면 펼쳐지는 환상 판타지',
  '유머': '낄낄대며 빠져드는 유쾌한 웃음',
  '추리': '단서를 찾아 비밀 푸는 추리',
  '상상력': '엉뚱함이 자라는 무한한 상상력',
  '하늘': '구름 위를 나는 자유로운 상상',
  '요리': '편식 잡는 즐거운 요리 놀이',
  '패션': '내 옷은 내가 고르는 패션 센스',
  '탈것': '씽씽 달리는 기차와 자동차',
  '스포츠': '규칙 배우고 땀 흘리는 스포츠',
  '미래상상': '외계인을 만나는 신나는 모험',
};

// ALL_TAXONOMY에 없는 외부 정적 특수 큐레이션 (칼데콧, 어린이도서연구회)
const NON_TAXONOMY_SPECIALS: UnifiedCurationItem[] = [
  {
    id: 'special-caldecott',
    subtitle: '전 세계 사서와 평론가가 극찬한 그림책계의 노벨상 수상작',
    title: '칼데콧 수상작',
    marketingTitle: MARKETING_HOOKS['칼데콧'],
    tag: '칼데콧',
    slug: 'caldecott',
    category: 'special',
  },
  {
    id: 'special-research',
    subtitle: '실패 없는 책육아를 위한 독서 전문가 100인의 엄선작',
    title: '어린이도서연구회 추천',
    marketingTitle: MARKETING_HOOKS['어린이도서연구회'],
    tag: '어린이도서연구회',
    slug: 'research-council',
    category: 'special',
  },
];

// ALL_TAXONOMY 중 특별 기획으로 분류할 slug 목록 (교과서수록, 겨울방학, 여름방학)
const SPECIAL_TAXONOMY_SLUGS = ['textbook', 'winter-vacation', 'summer-vacation'];

export const SPECIAL_CURATIONS: UnifiedCurationItem[] = [
  // 0. 겨울방학 권장도서
  ...ALL_TAXONOMY.filter(item => item.slug === 'winter-vacation').map((item): UnifiedCurationItem => ({
    id: `special-${item.slug}`,
    subtitle: item.subtitle,
    title: item.title,
    marketingTitle: MARKETING_HOOKS[item.tag] || MARKETING_HOOKS[item.slug] || item.title,
    tag: item.tag,
    slug: item.slug,
    category: 'special',
  })),
  // 1. 교과서수록 (특수 기획 1위)
  ...ALL_TAXONOMY.filter(item => item.slug === 'textbook').map((item): UnifiedCurationItem => ({
    id: `special-${item.slug}`,
    subtitle: item.subtitle,
    title: item.title,
    marketingTitle: MARKETING_HOOKS[item.tag] || MARKETING_HOOKS[item.slug] || item.title,
    tag: item.tag,
    slug: item.slug,
    category: 'special',
  })),
  // 2. 칼데콧 (특수 기획 2위)
  NON_TAXONOMY_SPECIALS[0],
  // 3. 여름방학 (특수 기획 3위)
  ...ALL_TAXONOMY.filter(item => item.slug === 'summer-vacation').map((item): UnifiedCurationItem => ({
    id: `special-${item.slug}`,
    subtitle: item.subtitle,
    title: item.title,
    marketingTitle: MARKETING_HOOKS[item.tag] || MARKETING_HOOKS[item.slug] || item.title,
    tag: item.tag,
    slug: item.slug,
    category: 'special',
  })),
  // 4. 어린이도서연구회 (특수 기획 4위)
  NON_TAXONOMY_SPECIALS[1],
];

// 태그별 카테고리 매핑 규칙
const CATEGORY_MAP: Record<string, 'emotion' | 'social' | 'nature_science' | 'art_imagination'> = {
  // 💖 마음·정서
  '잠자리': 'emotion',
  '자존감': 'emotion',
  '배려': 'emotion',
  '생명존중': 'emotion',
  '가족사랑': 'emotion',
  '상실': 'emotion',
  '용기': 'emotion',
  '위로': 'emotion',
  '행복': 'emotion',
  '용서': 'emotion',
  '분노조절': 'emotion',
  '감정조절': 'emotion',
  '질투': 'emotion',
  '두려움': 'emotion',
  '슬픔': 'emotion',
  '끈기': 'emotion',

  // 🤝 사회성·생활
  '적응': 'social',
  '우정': 'social',
  '정직': 'social',
  '나눔': 'social',
  '사회성': 'social',
  '규칙': 'social',
  '다문화': 'social',
  '다양성': 'social',
  '진로': 'social',
  '경제': 'social',
  '평화': 'social',
  '장애': 'social',
  '이웃': 'social',
  '미디어': 'social',
  '생활습관': 'social',
  '신체활동': 'social',
  '의사소통': 'social',
  '양성평등': 'social',

  // 🔬 호기심·자연
  '인체': 'nature_science',
  '자연관찰': 'nature_science',
  '환경보호': 'nature_science',
  '과학원리': 'nature_science',
  '곤충': 'nature_science',
  '우주': 'nature_science',
  '공룡': 'nature_science',
  '바다': 'nature_science',
  '날씨': 'nature_science',
  '인공지능': 'nature_science',
  '수학': 'nature_science',
  '발명': 'nature_science',
  '인문지리': 'nature_science',
  '동물도감': 'nature_science',
  '동물': 'nature_science',
  '식물': 'nature_science',
  '코딩': 'nature_science',
  '계절': 'nature_science',
  '자연재해': 'nature_science',

  // 🎨 예술·상상
  '우리문화': 'art_imagination',
  '역사이야기': 'art_imagination',
  '전래동화': 'art_imagination',
  '예술감성': 'art_imagination',
  '연극': 'art_imagination',
  '세계역사': 'art_imagination',
  '명화': 'art_imagination',
  '건축': 'art_imagination',
  '명절': 'art_imagination',
  '크리스마스': 'art_imagination',
  '새해': 'art_imagination',
  '한글': 'art_imagination',
  '글쓰기': 'art_imagination',
  '모험': 'art_imagination',
  '판타지': 'art_imagination',
  '유머': 'art_imagination',
  '추리': 'art_imagination',
  '상상력': 'art_imagination',
  '하늘': 'art_imagination',
  '요리': 'art_imagination',
  '패션': 'art_imagination',
  '탈것': 'art_imagination',
  '스포츠': 'art_imagination',
  '미래상상': 'art_imagination',
  '미래도시': 'art_imagination',
  '음악': 'art_imagination',
  '전통놀이': 'art_imagination',
  '괴물': 'art_imagination',
};

export const UNIFIED_TAXONOMY: UnifiedCurationItem[] = [
  ...SPECIAL_CURATIONS,
  ...ALL_TAXONOMY.filter(item => !SPECIAL_TAXONOMY_SLUGS.includes(item.slug)).map((item): UnifiedCurationItem => ({
    id: item.id,
    subtitle: item.subtitle,
    title: item.title,
    marketingTitle: MARKETING_HOOKS[item.tag] || MARKETING_HOOKS[item.slug] || item.title,
    tag: item.tag,
    slug: item.slug,
    category: CATEGORY_MAP[item.tag] || 'art_imagination',
  })),
];

export interface SituationPrescription {
  id: string;
  iconName: string;
  name: string;
  title: string;
  description: string;
  tags: string[];
}

export const SITUATION_PRESCRIPTIONS: SituationPrescription[] = [
  {
    id: 'all',
    iconName: 'LayoutGrid',
    name: '전체',
    title: '우리 아이 맞춤 그림책 처방전',
    description: '잠투정부터 사회성까지, 아이 상황에 딱 맞는 책을 골라드려요.',
    tags: [],
  },
  {
    id: 'nature',
    iconName: 'Leaf',
    name: '초록 지구·환경',
    title: '지구를 지키는 꼬마 환경지킴이',
    description: '동식물 친구들과 아름다운 자연을 만나요.',
    tags: ['환경보호', '자연관찰', '생명존중', '바다', '날씨', '곤충', '동물도감', '봄', '여름', '가을', '겨울', '동물', '식물'],
  },
  {
    id: 'sleep',
    iconName: 'Moon',
    name: '잠자리·수면',
    title: '밤마다 안 자려는 우리 아이에게',
    description: '포근한 동화로 평온한 밤과 꿀잠을 선물해요.',
    tags: ['잠자리'],
  },
  {
    id: 'arts',
    iconName: 'Palette',
    name: '정겨운 명절',
    title: '떡국부터 송편까지 우리 명절',
    description: '명절과 전통문화, 풍부한 예술 감성을 배워요.',
    tags: ['명절', '크리스마스', '세계역사', '전통놀이', '명화', '예술감성', '역사이야기', '건축', '연극', '음악', '스포츠'],
  },
  {
    id: 'emotions',
    iconName: 'Smile',
    name: '상실과 위로',
    title: '슬픔과 이별을 다독이는 다정한 위로',
    description: '다양한 감정을 이해하고 마음을 다독여줘요.',
    tags: ['상실', '분노조절', '두려움', '위로', '질투', '슬픔', '용서'],
  },
  {
    id: 'imagination',
    iconName: 'Lightbulb',
    name: '상상·창의력',
    title: '무한한 상상력과 흥미진진한 모험',
    description: '무한한 상상력과 흥미진진한 모험을 떠나요.',
    tags: ['상상력', '모험', '판타지', '유머', '추리', '미래상상', '하늘', '괴물', '미래도시'],
  },
  {
    id: 'language',
    iconName: 'BookOpen',
    name: '우리 문화 유산',
    title: '슬기와 지혜가 깃든 자랑스러운 우리 문화',
    description: '풍부한 어휘력과 옛이야기 지혜를 배워요.',
    tags: ['우리문화', '한글', '전래동화', '글쓰기'],
  },
  {
    id: 'diversity',
    iconName: 'Globe',
    name: '다름과 존중',
    title: '틀림이 아닌 다름, 편견 없는 시선',
    description: '서로의 다름을 존중하며 넓은 시선을 배워요.',
    tags: ['장애', '다문화', '다양성', '양성평등'],
  },
  {
    id: 'curated_hall',
    iconName: 'Award',
    name: '교과서·수상작',
    title: '전문가와 교과서가 검증한 필독서',
    description: '교과서 수록도서와 검증된 추천 필독서예요.',
    tags: ['겨울방학2026', '교과서수록', '칼데콧', '여름방학2026', '어린이도서연구회'],
  },
  {
    id: 'social',
    iconName: 'Users',
    name: '친구·사회성',
    title: '기관 적응과 사이좋은 또래 관계',
    description: '배려와 규칙을 익히며 따뜻한 우정을 쌓아요.',
    tags: ['적응', '사회성', '우정', '배려', '나눔', '규칙', '의사소통'],
  },
  {
    id: 'self_esteem',
    iconName: 'Heart',
    name: '자존감·자신감',
    title: '기죽지 않고 단단한 마음과 용기',
    description: '포기하지 않는 단단한 마음과 용기를 키워요.',
    tags: ['자존감', '용기', '끈기', '행복'],
  },
  {
    id: 'habits',
    iconName: 'Sparkles',
    name: '생활습관·청결',
    title: '스스로 깨끗하고 바른 생활습관',
    description: '스스로 실천하는 바른 생활 습관을 익혀요.',
    tags: ['생활습관', '미디어', '경제', '요리', '패션', '신체활동'],
  },
  {
    id: 'science',
    iconName: 'Compass',
    name: '과학·탐구',
    title: '공룡부터 우주까지 신나는 탐구',
    description: '우주와 과학 원리로 탐구 호기심을 채워요.',
    tags: ['과학원리', '수학', '우주', '인체', '공룡', '발명', '인공지능', '코딩', '인문지리'],
  },
  {
    id: 'family',
    iconName: 'Home',
    name: '가족·이웃',
    title: '가장 따뜻한 가족 사랑과 이웃',
    description: '가족의 소중함과 따뜻한 이웃 사랑을 전해요.',
    tags: ['가족사랑', '이웃', '평화'],
  },
];

/**
 * DB에 저장된 다양한 세부 주제 태그를 공식 큐레이션(UNIFIED_TAXONOMY) 태그로 매핑하는 동의어 사전
 */
export const TAG_SYNONYMS: Record<string, string> = {
  // 학교/기관 적응
  '학교생활': '적응',
  '유치원': '적응',
  '어린이집': '적응',
  '기관적응': '적응',
  // 친구/우정
  '친구관계': '우정',
  '친구': '우정',
  // 감정/마음
  '감정조절': '분노조절',
  '감정표현': '분노조절',
  '감정': '분노조절',
  '마음다스리기': '분노조절',
  '자신감': '자존감',
  '성장': '자존감',
  // 언어/말놀이
  '바른언어': '한글',
  '말놀이': '한글',
  '우리말': '한글',
  '언어': '한글',
  // 이야기/역사
  '옛이야기': '전래동화',
  '역사': '역사이야기',
  '지혜와생각': '과학원리',
  '지혜': '전래동화',
  // 이별/상실
  '이별': '상실',
  // 협력/인성
  '협력': '배려',
  '인성': '정직',
  // 동물/식물
  '동물도감': '생명존중',
  '동물': '생명존중',
  // 시즌/크리스마스
  '성탄절': '크리스마스',
  '산타': '크리스마스',
};

/**
 * 태그명으로 해당하는 큐레이션 항목(slug 포함)을 찾는 헬퍼 함수
 * (동의어 변환 및 완전 일치 매칭을 최우선으로 하여 오매칭 방지)
 */
export function findCurationByTag(rawTag: string): UnifiedCurationItem | undefined {
  const cleanTag = rawTag.replace(/^#/, '').split(/[?&]/)[0].trim();
  if (!cleanTag) return undefined;

  const normalizedTag = TAG_SYNONYMS[cleanTag] || cleanTag;

  // 1. tag 또는 slug 완전 일치 검사 (동의어 정규화 태그 우선)
  const exactMatch = UNIFIED_TAXONOMY.find(
    item => item.tag === normalizedTag || item.slug === normalizedTag || item.tag === cleanTag || item.slug === cleanTag
  );
  if (exactMatch) return exactMatch;

  // 2. 일치하지 않는 경우 태그 접두/접미 매칭 (예: '초등1학년' -> '교과서수록')
  return UNIFIED_TAXONOMY.find(
    item => item.tag === normalizedTag || normalizedTag.startsWith(item.tag) || cleanTag.startsWith(item.tag)
  );
}

/**
 * `/collections?tab=...` 쿼리 파라미터 값을 유효한 SITUATION_PRESCRIPTIONS.id로 정규화한다.
 * - 영문 ID (대소문자/하이픈 허용: sleep, curated_hall, curated-hall 등)
 * - 한글 탭명 (예: 잠자리·수면, 친구·사회성)
 * - 탭에 속한 큐레이션 태그/동의어 (예: 잠자리, 칼데콧, 친구관계)
 * - 유효하지 않거나 비어 있으면 'all' 반환
 */
export function resolveSituationTabId(rawTab?: string | null): string {
  if (!rawTab) return 'all';
  const cleaned = rawTab.replace(/^#/, '').trim();
  if (!cleaned) return 'all';

  const normalizedId = cleaned.toLowerCase().replace(/-/g, '_');

  // 1. 영문 ID 정확 일치
  const byId = SITUATION_PRESCRIPTIONS.find((p) => p.id.toLowerCase() === normalizedId);
  if (byId) return byId.id;

  // 2. 탭 이름 정확 일치
  const byName = SITUATION_PRESCRIPTIONS.find((p) => p.name === cleaned);
  if (byName) return byName.id;

  // 3. 포함된 태그 또는 동의어 일치
  const normalizedTag = TAG_SYNONYMS[cleaned] || cleaned;
  const byTag = SITUATION_PRESCRIPTIONS.find(
    (p) => p.id !== 'all' && (p.tags.includes(normalizedTag) || p.tags.includes(cleaned))
  );
  if (byTag) return byTag.id;

  return 'all';
}

/**
 * 기존 쿼리 파라미터(예: utm_*)를 유지하면서 `/collections` 탭 쿼리를 반영한 URL을 생성한다.
 * `'all'` 선택 시 `tab` 파라미터를 제거해 깔끔한 `/collections` 경로를 유지한다.
 */
export function buildCollectionsTabUrl(
  pathname: string,
  currentSearch: string,
  tabId: string
): string {
  const nextParams = new URLSearchParams(currentSearch);
  const resolvedId = resolveSituationTabId(tabId);

  if (resolvedId !== 'all') {
    nextParams.set('tab', resolvedId);
  } else {
    nextParams.delete('tab');
  }

  const nextQuery = nextParams.toString();
  return nextQuery ? `${pathname}?${nextQuery}` : pathname;
}

