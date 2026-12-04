from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
page = ROOT / 'index.html'
html = page.read_text()
start, end = '// UltraHybrid shared teams and recovery context.', '// End UltraHybrid shared teams and recovery context.'
sources = ['hyrox-team-model.js', 'hyrox-teams-ui.js', 'hyrox-recovery-context.js']
bundle = start + '\n' + '\n'.join((ROOT / 'components' / name).read_text() for name in sources) + '\n' + end
if start in html:
    left, rest = html.split(start, 1)
    _, right = rest.split(end, 1)
    html = left + bundle + right
else:
    anchor = '// End UltraHybrid HYROX integration.'
    assert html.count(anchor) == 1
    html = html.replace(anchor, anchor + '\n' + bundle)
style_start, style_end = '<!-- UltraHybrid teams styles -->', '<!-- End UltraHybrid teams styles -->'
style = style_start + '\n<style>\n' + (ROOT / 'components/hyrox-teams.css').read_text() + '\n</style>\n' + style_end
if style_start in html:
    left, rest = html.split(style_start, 1)
    _, right = rest.split(style_end, 1)
    html = left + style + right
else:
    assert html.count('</head>') == 1
    html = html.replace('</head>', style + '\n</head>')
page.write_text(html)
print('Embedded teams and recovery context:', ', '.join(sources))
