// 던지기 진단용. 국토부 실거래가 API가 왜 파싱되지 않는지 상태 코드와 오류 태그만 출력한다.
const key = process.env.DATA_GO_KR_KEY ?? '';
const targets = {
  sale: 'https://apis.data.go.kr/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade',
  presale: 'https://apis.data.go.kr/1613000/RTMSDataSvcSilvTrade/getRTMSDataSvcSilvTrade',
};
const scrub = (value) => {
  let out = String(value);
  for (const secret of [key, encodeURIComponent(key)]) if (secret) out = out.split(secret).join('***');
  return out.replace(/\s+/g, ' ');
};

console.log(`key_present=${Boolean(key)}`);
for (const [name, url] of Object.entries(targets)) {
  const query = new URLSearchParams({ serviceKey: key, LAWD_CD: '11710', DEAL_YMD: '202610', numOfRows: '3', pageNo: '1' });
  try {
    const response = await fetch(`${url}?${query}`, { signal: AbortSignal.timeout(20000) });
    const body = await response.text();
    const tags = ['resultCode', 'resultMsg', 'returnReasonCode', 'returnAuthMsg', 'errMsg']
      .map((tag) => [tag, new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(body)?.[1]])
      .filter(([, value]) => value !== undefined)
      .map(([tag, value]) => `${tag}=${scrub(value)}`);
    console.log(`${name} status=${response.status} type=${response.headers.get('content-type')} length=${body.length} items=${(body.match(/<item>/g) ?? []).length}`);
    console.log(`${name} ${tags.length ? tags.join(' ') : `head=${scrub(body).slice(0, 200)}`}`);
  } catch (error) {
    console.log(`${name} fetch_failed=${error?.name}`);
  }
}
