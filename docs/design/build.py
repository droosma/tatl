#!/usr/bin/env python3
"""Builds mockup.html (self-contained) from mockup.src.html, tokens.css, components.css and icons/*.svg.
Run: python3 docs/design/build.py
The mockup uses the same markup and CSS as the real pages. Only three things differ:
body -> .page, the two color schemes become .theme-light / .theme-dark, and /icons/*.svg become data: URLs."""
import pathlib, re, urllib.parse
here = pathlib.Path(__file__).parent
read = lambda name: (here / name).read_text()
data_url = lambda m: 'data:image/svg+xml,' + urllib.parse.quote(read('icons/' + m.group(1)).strip(), safe="/:=' ")

tokens = read('tokens.css')
dark = re.search(r'@media \(prefers-color-scheme: dark\) \{\n  :root \{(.*?)\n  \}\n\}', tokens, re.S)
light = tokens[:dark.start()].replace(':root {', '.theme-light, .theme-dark {', 1)
css = light + '.theme-dark {' + dark.group(1) + '\n}\n' + re.sub(r'(?m)^body \{', '.page {', read('components.css'))
css = re.sub(r'url\(/icons/([\w-]+\.svg)\)', lambda m: 'url("' + data_url(m).replace('"', "'") + '")', css)

src = read('mockup.src.html')
phones = re.search(r'<!--PHONES-->(.*)<!--/PHONES-->', src, re.S).group(1)
strips = ''.join(f'<section class="strip theme-{t}"><h2 class="strip-title">{t.title()}</h2><div class="phones">{phones.replace("{T}", t)}</div></section>' for t in ('dark', 'light'))
html = src.replace(phones, '').replace('<!--PHONES--><!--/PHONES-->', strips).replace('/*CSS*/', css)
html = re.sub(r'src="/icons/([\w-]+\.svg)"', lambda m: 'src="' + data_url(m).replace('"', "'") + '"', html)
assert not re.search(r'(src|href)="(/|http)|url\((/|http)', html), 'the mockup must not make requests'
(here / 'mockup.html').write_text(html)
print('mockup.html', len(html), 'bytes')
