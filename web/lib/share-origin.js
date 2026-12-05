// The system share sheet sends Sec-Fetch-Site "none" (some browsers omit it); the page itself sends "same-origin".
// Cross-site and same-site posts come from another page and are refused.
export const fromShareSheet = (request) => ['none', 'same-origin', null].includes(request.headers.get('Sec-Fetch-Site'));
