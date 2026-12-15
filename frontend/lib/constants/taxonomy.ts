export interface CurationTag {
  id: number;
  subtitle: string;
  title: string;
  tag: string;
  slug: string;
}

export const ALL_TAXONOMY: CurationTag[] = [
  // 🏆 GA4 데이터 기반 TOP 10 테마/주제 큐레이션 (우선순위 최상단 배치)
  { id: 35, subtitle: "초록 지구를 지키는 꼬마 환경 지킴이의 실천", title: "초록 지구 환경 그림책", tag: "환경보호", slug: "eco" },
  { id: 1, subtitle: "눕자마자 스르륵, 잠투정 없는 포근한 수면 의식", title: "스르륵 꿀잠 그림책", tag: "잠자리", slug: "sleep" },
  { id: 57, subtitle: "설날 떡국부터 추석 송편까지 정겨운 우리 명절", title: "한국의 정겨운 명절", tag: "명절", slug: "holiday" },
  { id: 8, subtitle: "갑작스러운 이별과 슬픔을 다독이는 다정한 위로", title: "상실과 이별 그림책", tag: "상실", slug: "loss" },
  { id: 65, subtitle: "틀에 갇히지 않은 엉뚱함이 자라는 무한한 상상력", title: "상상의 날개를 활짝", tag: "상상력", slug: "imagination" },
  { id: 48, subtitle: "조상들의 슬기와 지혜가 깃든 자랑스러운 우리 문화", title: "지혜 가득 문화 유산", tag: "우리문화", slug: "culture" },
  { id: 29, subtitle: "틀림이 아닌 다름, 편견 없는 따뜻한 세상", title: "편견 없는 눈그림책", tag: "장애", slug: "inclusion" },
  { id: 54, subtitle: "피라미드부터 에펠탑까지 방구석 세계 역사 여행", title: "세계 역사와 문화", tag: "세계역사", slug: "world-history" },
  { id: 34, subtitle: "숲속과 들판의 작은 생명을 발견하는 자연 관찰", title: "호기심 자연 관찰", tag: "자연관찰", slug: "nature" },
  { id: 59, subtitle: "그림책으로 즐겁게 깨치는 우리 아이 첫 한글", title: "소중한 우리 한글", tag: "한글", slug: "language" },

  // 일반 큐레이션 테마
  { id: 3, subtitle: "실수해도 괜찮아! 작은 일에 기죽지 않는 단단한 마음", title: "단단한 자존감 그림책", tag: "자존감", slug: "self-esteem" },
  { id: 4, subtitle: "“내 거야!” 욕심부리던 아이의 따뜻한 양보와 배려", title: "다정한 배려 그림책", tag: "배려", slug: "care" },
  { id: 5, subtitle: "작고 소중한 생명의 가치와 따뜻한 온기", title: "사랑스러운 동물 친구들", tag: "생명존중", slug: "animal" },
  { id: 6, subtitle: "세상에서 가장 포근한 엄마 아빠의 무조건적인 사랑", title: "따뜻한 가족 사랑", tag: "가족사랑", slug: "family" },
  { id: 7, subtitle: "새 학기 낯가림 걱정 없는 즐거운 유치원 적응", title: "유치원과 학교생활", tag: "적응", slug: "school" },
  { id: 9, subtitle: "겁 많은 아이의 씩씩한 한 걸음과 용기", title: "씩씩한 용기 그림책", tag: "용기", slug: "courage" },
  { id: 10, subtitle: "처음 만난 친구와 다정하게 마음을 나누는 우정", title: "다정한 내 친구", tag: "우정", slug: "friendship" },
  { id: 11, subtitle: "거짓말 대신 솔직하게 털어놓는 용기 있는 마음", title: "정직한 마음 그림책", tag: "정직", slug: "honesty" },
  { id: 12, subtitle: "나눌수록 배가 되는 기쁨과 함께하는 행복", title: "함께 나누는 기쁨", tag: "나눔", slug: "sharing" },
  { id: 13, subtitle: "소리 지르고 떼쓸 때, 폭발하는 화를 다스리는 지혜", title: "화를 다스리는 그림책", tag: "분노조절", slug: "anger" },
  { id: 15, subtitle: "동생이 생겨 샘내는 첫째 아이의 마음 처방전", title: "시샘을 지우는 그림책", tag: "질투", slug: "jealousy" },
  { id: 16, subtitle: "어두운 밤과 깜깜한 두려움을 이겨내는 포근함", title: "밤이 무섭지 않은 책", tag: "두려움", slug: "fear" },
  { id: 17, subtitle: "조금만 어려워도 포기하지 않는 끈기와 성취감", title: "포기하지 않는 끈기", tag: "끈기", slug: "patience" },
  { id: 18, subtitle: "오늘 하루 속상했던 아이 마음을 안아주는 다정한 품", title: "따뜻한 위로 그림책", tag: "위로", slug: "comfort" },
  { id: 19, subtitle: "사소한 일상 속에서 반짝이는 감사의 행복", title: "매일매일 행복 그림책", tag: "행복", slug: "happiness" },
  { id: 20, subtitle: "먼저 손 내밀고 “미안해”라고 말하는 성숙한 용기", title: "미안해와 괜찮아", tag: "용서", slug: "forgiveness" },
  { id: 21, subtitle: "또래와 사이좋게 어울리는 우리 아이 첫 사회성", title: "다정한 첫 사회성", tag: "사회성", slug: "social" },
  { id: 23, subtitle: "공공장소 예절과 모두를 배려하는 바른 규칙", title: "약속을 지키는 그림책", tag: "규칙", slug: "rules" },
  { id: 24, subtitle: "다양한 문화와 사람들을 편견 없이 품는 넓은 시선", title: "세계 시민 그림책", tag: "다문화", slug: "global" },
  { id: 25, subtitle: "내가 좋아하는 일과 미래를 꿈꾸는 다양한 직업", title: "내 꿈을 찾는 그림책", tag: "진로", slug: "jobs" },
  { id: 26, subtitle: "마트에서 떼쓰지 않는 올바른 소비 습관과 경제 상식", title: "현명한 돈 쓰기", tag: "경제", slug: "economy" },
  { id: 28, subtitle: "싸우지 않고 대화로 해결하는 평화로운 마음", title: "평화를 지키는 그림책", tag: "평화", slug: "peace" },
  { id: 31, subtitle: "엘리베이터에서 반갑게 인사하는 다정한 우리 이웃", title: "우리 동네 이웃 사촌", tag: "이웃", slug: "community" },
  { id: 32, subtitle: "스마트폰을 내려놓고 책을 펼치는 올바른 미디어 습관", title: "스마트폰 조절 그림책", tag: "미디어", slug: "media" },
  { id: 33, subtitle: "머리부터 발끝까지 궁금증을 풀어주는 신비한 우리 몸", title: "신비한 우리 몸", tag: "인체", slug: "body" },
  { id: 36, subtitle: "“왜 그래요?” 호기심 폭발할 때 만나는 첫 과학 원리", title: "호기심 가득 과학원리", tag: "과학원리", slug: "science" },
  { id: 37, subtitle: "꽃피고 새싹 돋는 봄날의 싱그러운 생명력", title: "따스한 봄날 그림책", tag: "봄", slug: "spring" },
  { id: 38, subtitle: "꿈틀꿈틀 작은 곤충들의 신비롭고 위대한 한살이", title: "꿈틀꿈틀 곤충 나라", tag: "곤충", slug: "bugs" },
  { id: 39, subtitle: "우주선 타고 떠나는 신비로운 은하계와 별빛 여행", title: "별빛 가득 우주 여행", tag: "우주", slug: "space" },
  { id: 40, subtitle: "수억 년 전 지구를 지배한 거대한 공룡의 세계", title: "거대한 공룡의 세계", tag: "공룡", slug: "dinosaurs" },
  { id: 41, subtitle: "푸른 바닷속 거대 고래와 함께 떠나는 심해 탐험", title: "푸른 바다 탐험", tag: "바다", slug: "ocean" },
  { id: 43, subtitle: "비, 눈, 번개, 무지개의 신비로운 하늘 날씨 비밀", title: "변화무쌍 날씨 탐구", tag: "날씨", slug: "weather" },
  { id: 45, subtitle: "로봇과 인공지능이 함께하는 편리하고 신기한 미래", title: "로봇과 인공지능", tag: "인공지능", slug: "ai" },
  { id: 46, subtitle: "숫자와 모양이 놀이처럼 재미있어지는 첫 수학", title: "재미있는 수학 놀이", tag: "수학", slug: "math" },
  { id: 47, subtitle: "불편함을 기발한 아이디어로 바꾼 세상을 바꾼 발명", title: "세상을 바꾼 발명", tag: "발명", slug: "invention" },
  { id: 49, subtitle: "타임머신 타고 떠나는 흥미진진한 한국사 대모험", title: "지혜로운 역사 이야기", tag: "역사이야기", slug: "history" },
  { id: 50, subtitle: "할머니 무릎에서 듣던 구수하고 지혜로운 옛이야기", title: "구수한 옛이야기", tag: "전래동화", slug: "folktale" },
  { id: 51, subtitle: "아이의 감수성과 색채 감각을 깨우는 프리미엄 예술", title: "감성 풍부 꼬마 예술", tag: "예술감성", slug: "art" },
  { id: 53, subtitle: "온몸으로 감정을 표현하며 자신감을 키우는 무대 연극", title: "배우들의 무대 연극", tag: "연극", slug: "theater" },
  { id: 55, subtitle: "모네와 고흐의 걸작을 감상하는 미술관 명화 산책", title: "미술관에서 만난 명화", tag: "명화", slug: "painting" },
  { id: 56, subtitle: "세계의 신기한 건축물과 공간의 아름다움", title: "튼튼한 건축과 집", tag: "건축", slug: "architecture" },
  { id: 60, subtitle: "생각을 문장으로 표현하는 창의적인 첫 글쓰기", title: "상상 가득 글쓰기", tag: "글쓰기", slug: "writing" },
  { id: 61, subtitle: "어두운 숲속도 두렵지 않은 씩씩한 모험가의 용기", title: "씩씩한 모험 이야기", tag: "모험", slug: "adventure" },
  { id: 62, subtitle: "문 하나만 열면 펼쳐지는 신비롭고 환상적인 판타지", title: "호기심 가득 판타지", tag: "판타지", slug: "fantasy" },
  { id: 63, subtitle: "책 싫어하는 아이도 낄낄대며 빠져드는 유쾌한 웃음", title: "유쾌한 유머 그림책", tag: "유머", slug: "humor" },
  { id: 64, subtitle: "단서를 모아 미스터리를 푸는 흥미진진 추리 비밀", title: "명탐정의 추리 비밀", tag: "추리", slug: "mystery" },
  { id: 66, subtitle: "하늘 높이 날아올라 구름 위를 달리는 자유로운 상상", title: "하늘을 나는 상상", tag: "하늘", slug: "aviation" },
  { id: 67, subtitle: "편식 잡는 즐거운 요리 놀이와 올바른 식사 예절", title: "맛있는 요리조리", tag: "요리", slug: "cooking" },
  { id: 68, subtitle: "내 옷은 내가 고르는 주도적인 개성과 패션 센스", title: "내 멋진 옷과 패션", tag: "패션", slug: "fashion" },
  { id: 69, subtitle: "기차, 경찰차, 소방차! 씽씽 달리는 탈것 마니아의 세계", title: "씽씽 달리는 탈것", tag: "탈것", slug: "vehicles" },
  { id: 70, subtitle: "규칙을 배우고 건강하게 땀 흘리는 즐거운 스포츠", title: "튼튼한 신체 스포츠", tag: "스포츠", slug: "sports" },
  { id: 73, subtitle: "온몸을 맘껏 움직이며 스트레스를 날리는 신체 놀이", title: "신나게 몸을 움직여요", tag: "신체활동", slug: "physical-activity" },
  { id: 75, subtitle: "잔소리 없이 스스로 씻고 양치하는 바른 생활 습관", title: "깨끗하고 올바른 습관", tag: "생활습관", slug: "habit" },
  { id: 76, subtitle: "한눈에 펼쳐지는 세계 지도와 흥미진진한 지형 탐험", title: "세계 지도 여행", tag: "인문지리", slug: "geography" },
  { id: 77, subtitle: "사자부터 펭귄까지! 동물원에 온 듯 생생한 동물 도감", title: "생생한 동물 도감", tag: "동물도감", slug: "animal-encyclopedia" },
  { id: 78, subtitle: "미지의 행성과 신비한 외계 생명체를 만나는 SF 모험", title: "상상 속 외계인", tag: "미래상상", slug: "future-imagination" },
  { id: 79, subtitle: "방학 30일, 문해력과 독서 습관을 키우는 학년별 필독서", title: "여름방학 추천도서", tag: "여름방학2026", slug: "summer-vacation" },
  { id: 80, subtitle: "어휘력과 수업 자신감을 키워주는 초등 국어 교과서 수록도서", title: "교과서 수록도서", tag: "교과서수록", slug: "textbook" },
  { id: 81, subtitle: "푸른 파도와 시원한 바람이 가득한 싱그러운 여름", title: "싱그러운 여름 그림책", tag: "여름", slug: "summer" },
  { id: 82, subtitle: "바스락 낙엽 밟으며 따스한 온기를 느끼는 가을 감성", title: "바스락 가을 감성 그림책", tag: "가을", slug: "autumn" },
  { id: 83, subtitle: "하얀 눈 내리는 날, 마음까지 훈훈해지는 포근한 겨울", title: "포근한 겨울 감성 그림책", tag: "겨울", slug: "winter" },
  { id: 84, subtitle: "산타를 기다리는 설렘 가득한 성탄절 이야기", title: "두근두근 크리스마스", tag: "크리스마스", slug: "christmas" },
  { id: 85, subtitle: "한 살 더 자라는 아이의 설레는 새해 다짐과 시작", title: "설레는 새해 그림책", tag: "새해", slug: "new-year" },
  { id: 86, subtitle: "서울시교육청어린이도서관이 고른 학년별 필독서", title: "2026 겨울방학 추천도서", tag: "겨울방학2026", slug: "winter-vacation" }
];

export const VALID_AI_TAGS = [
  // 🏆 GA4 TOP 10 태그 우선 배치
  "환경보호", "잠자리", "명절", "상실", "상상력", "우리문화", "장애", "세계역사", "자연관찰", "한글",

  // 기존 유효 태그
  "가족사랑", "모험", "인체", "판타지", "사회성",
  "자존감", "전래동화", "계절", "봄", "여름", "가을", "겨울", "크리스마스", "생명존중", "다양성", "예술감성", "배려", "역사이야기", "용기",
  "감정조절", "우정", "과학원리", "정직", "곤충", "적응", "나눔", "우주", "분노조절",
  "규칙", "공룡", "슬픔", "다문화", "바다", "질투", "진로", "식물", "두려움", "경제", "날씨",
  "끈기", "의사소통", "코딩", "위로", "평화", "인공지능", "행복", "수학", "용서",
  "양성평등", "발명", "음악", "이웃", "연극", "미디어", "명화", "건축", "유머",
  "전통놀이", "추리", "글쓰기", "하늘", "요리", "패션", "탈것",
  "스포츠", "괴물", "미래도시", "신체활동", "자연재해", "생활습관", "인문지리", "동물도감", "미래상상",
  "여름방학2026", "겨울방학2026", "교과서수록", "새해"
];

// 노출 가능한 태그들의 전체 객체 추출
export const VALID_TAXONOMY = ALL_TAXONOMY.filter(item => VALID_AI_TAGS.includes(item.tag));
