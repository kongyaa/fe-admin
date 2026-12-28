// 가짜 국토부 실거래 응답의 글. 다른 것을 불러오지 않는다.
export const itemXml = (fields) => `<item>${Object.entries({
  aptNm: '가나 1단지', umdNm: '망월동', buildYear: '2020', dealAmount: '82,500', excluUseAr: '84.9871', floor: '12',
  dealingGbn: '중개거래', dealYear: '2026', dealMonth: '9', dealDay: '3', jibun: '12-3', aptSeq: '41450-1', landLeaseholdGbn: 'N', ...fields,
}).map(([name, value]) => (value === null ? '' : `<${name}>${value}</${name}>`)).join('')}</item>`;

export const bodyXml = (items) => '<response><header><resultCode>000</resultCode></header>'
  + `<body><items>${items.join('')}</items><totalCount>${items.length}</totalCount></body></response>`;
