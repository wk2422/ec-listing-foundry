"""真实 AI 集成自检：覆盖识图描述、卖点、视觉策略、逐图提示词、生图任务。"""
import base64
import json
import pathlib
import time
import urllib.error
import urllib.request

BASE = 'http://localhost:4173'
ROOT = pathlib.Path(__file__).resolve().parent.parent
report = []


def call(path, body=None, method=None, timeout=240):
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    req = urllib.request.Request(
        BASE + path,
        data=data,
        headers={'content-type': 'application/json'} if data else {},
        method=method or ('POST' if data else 'GET'),
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            try:
                payload = json.loads(raw)
            except Exception:
                payload = raw.decode('utf-8', 'replace')[:500]
            return r.status, payload, dict(r.headers)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            payload = json.loads(raw)
        except Exception:
            payload = raw.decode('utf-8', 'replace')[:500]
        return e.code, payload, dict(e.headers)


def note(name, status, detail, ok=True):
    line = f"- {'PASS' if ok else 'FAIL'} **{name}** — HTTP {status} — {detail}"
    report.append(line)
    print(line, flush=True)


def image_data_url():
    candidates = [ROOT / 'tmp' / 'proxy-image-test.png']
    candidates += sorted((ROOT / 'data' / 'uploads').glob('*.png'))
    for p in candidates:
        if p.exists():
            return 'data:image/png;base64,' + base64.b64encode(p.read_bytes()).decode()
    raise RuntimeError('没有可用的测试图片')


def main():
    image = image_data_url()
    brief = {
        'name': '拾山茶事 · 陶瓷手冲滤杯',
        'categoryKey': 'home',
        'platformKey': 'taobao',
        'priceMode': 'provided',
        'priceText': '¥129',
        'promoText': '',
        'description': '',
        'stylePreference': '自然、温暖、留白',
        'imageCount': 1,
        'images': [{'id': 'img1', 'name': 'front.png', 'role': 'front'}],
    }

    # 1) 识图描述
    status, desc, _ = call(
        '/api/describe',
        {
            'product': {'name': brief['name'], 'categoryKey': 'home', 'platformKey': 'taobao'},
            'images': [{'id': 'img1', 'name': 'front.png', 'role': 'front', 'dataUrl': image}],
        },
        timeout=300,
    )
    description = (desc or {}).get('description') or ''
    ok = status == 200 and len(description) >= 20
    note('识图描述 /api/describe', status, f"provider={desc.get('provider')}, chars={len(description)}", ok)
    brief['description'] = description

    # 2) 卖点候选
    status, selling, headers = call('/api/selling', {'brief': brief, 'variation': 0, 'excludeTexts': []})
    points = (selling or {}).get('selling') or []
    ok = status == 200 and len(points) >= 3
    note('卖点生成 /api/selling', status, f"provider={selling.get('provider')}, count={len(points)}", ok)
    selected = [
        {'text': p['text'], 'dimensionKey': p['dimensionKey'], 'evidenceIds': p.get('evidenceIds', [])}
        for p in points[:3]
    ]

    # 3) 视觉策略
    status, strategy_result, _ = call(
        '/api/strategy',
        {'brief': brief, 'templateId': 'tpl_universal_v1', 'selectedSellingPoints': selected},
        timeout=300,
    )
    plan = (strategy_result or {}).get('plan') or {}
    strategy = (strategy_result or {}).get('strategy') or {}
    ok = status == 200 and bool(strategy.get('theme')) and len(strategy.get('units') or []) >= 5
    note(
        '视觉策略 /api/strategy',
        status,
        f"theme={strategy.get('theme')}, units={len(strategy.get('units') or [])}, main={len(plan.get('main', {}).get('order') or [])}",
        ok,
    )

    # 4) 逐图提示词
    status, prompt_result, _ = call(
        '/api/prompts',
        {
            'brief': brief,
            'templateId': 'tpl_universal_v1',
            'selectedSellingPoints': selected,
            'strategy': strategy,
        },
        timeout=300,
    )
    compiled = (prompt_result or {}).get('compiled') or {}
    prompts = compiled.get('prompts') or []
    ok = status == 200 and len(prompts) >= 5 and all('无任何文字' in p.get('prompt', '') or '不生成任何文字' in p.get('prompt', '') for p in prompts)
    note(
        '逐图提示词 /api/prompts',
        status,
        f"prompts={len(prompts)}, copies={len(compiled.get('copies') or [])}, marketing={bool(compiled.get('marketing', {}).get('title'))}",
        ok,
    )

    # 5) 规则草稿（不调用 AI，只验证接口与来源标记）
    status, draft, _ = call(
        '/api/rule-draft',
        {'brief': brief, 'templateId': 'tpl_universal_v1', 'selectedSellingPoints': selected},
        timeout=120,
    )
    draft_strategy = (draft or {}).get('strategy') or {}
    ok = status == 200 and draft_strategy.get('source') == 'rule'
    note('规则草稿 /api/rule-draft', status, f"source={draft_strategy.get('source')}", ok)

    # 6) 同步生图：取第一条提示词限量生成
    first = prompts[0] if prompts else None
    if first:
        gen_body = {
            'productName': brief['name'],
            'compiled': {
                'globalVisual': compiled.get('globalVisual'),
                'prompts': [first],
            },
            'limits': {'maxMain': 1, 'maxDetail': 0},
        }
        status, gen, _ = call('/api/generate', gen_body, timeout=300)
        ok = status == 200 and len(gen.get('items') or []) == 1
        note('同步生图 /api/generate', status, f"provider={gen.get('provider')}, items={len(gen.get('items') or [])}", ok)

        # 7) 异步任务
        status, job, _ = call('/api/jobs', gen_body, timeout=120)
        job_id = (job or {}).get('jobId')
        ok = status == 202 and bool(job_id)
        note('异步任务 /api/jobs (创建)', status, f"jobId={job_id}, scope={job.get('scope')}", ok)
        if job_id:
            final = None
            for _ in range(120):
                st, rec, _ = call(f'/api/jobs/{job_id}')
                if st == 200 and rec.get('status') != 'running':
                    final = rec
                    break
                time.sleep(3)
            ok = bool(final and final.get('status') in ('succeeded', 'partial'))
            note(
                '异步任务 /api/jobs (完成)',
                200 if final else 504,
                f"status={final.get('status') if final else 'timeout'}, items={len(final.get('items') or []) if final else 0}",
                ok,
            )
            status, regen, _ = call(f'/api/jobs/{job_id}/regenerate', {'unitKey': first['unitKey']}, timeout=300)
            ok = status == 200 and bool(regen.get('image'))
            note('单张重生 /api/jobs/:id/regenerate', status, f"image={bool(regen.get('image'))}", ok)

    out = ROOT / 'tmp' / 'ai-integration-report.md'
    out.write_text('# 真实 AI 集成自检报告\n\n' + '\n'.join(report) + '\n', encoding='utf-8')
    print(f'\nreport: {out}')


if __name__ == '__main__':
    main()
