/* Rexford qualifier funnel engine.
   Each funnel page defines window.FUNNEL = { name, endpoint, score(a), subject(a, r), interstitial(a), thanks(r) }
   and marks up steps as .fq-step elements inside #fq. */
(function () {
  var cfg = window.FUNNEL;
  var root = document.getElementById('fq');
  if (!cfg || !root) return;

  var steps = Array.prototype.slice.call(root.querySelectorAll('.fq-step'));
  var bar = root.querySelector('.fq-bar span');
  var count = root.querySelector('.fq-count');
  var answers = {};
  var current = 0;
  var started = false;

  // Capture attribution once per visit
  var params = new URLSearchParams(location.search);
  var attribution = {};
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'].forEach(function (k) {
    if (params.get(k)) attribution[k] = params.get(k);
  });
  attribution.referrer = document.referrer || 'direct';
  attribution.landing_page = location.pathname;

  function track(event, data) {
    try { if (window.gtag) window.gtag('event', event, Object.assign({ funnel: cfg.name }, data || {})); } catch (e) {}
  }

  function show(i) {
    steps.forEach(function (s, n) { s.classList.toggle('active', n === i); });
    current = i;
    var counted = function (s) { return !s.hasAttribute('data-aside') && !s.hasAttribute('data-final'); };
    var total = steps.filter(counted).length;
    var pos = Math.max(1, Math.min(steps.slice(0, i + 1).filter(counted).length, total));
    if (bar) bar.style.width = Math.round((pos / total) * 100) + '%';
    if (count) count.textContent = steps[i].hasAttribute('data-final') ? 'Done' : 'Step ' + pos + ' of ' + total;
    root.querySelector('.fq-back').style.visibility = (i === 0 || steps[i].hasAttribute('data-final')) ? 'hidden' : 'visible';
    track('funnel_step', { step: steps[i].getAttribute('data-id') || i });
    var first = steps[i].querySelector('button, input, select');
    if (first && started) { try { first.focus({ preventScroll: true }); } catch (e) {} }
  }

  function indexOfId(id) {
    for (var n = 0; n < steps.length; n++) if (steps[n].getAttribute('data-id') === id) return n;
    return -1;
  }

  function next() {
    var nextIdx = current + 1;
    while (nextIdx < steps.length && steps[nextIdx].hasAttribute('data-aside')) nextIdx++;
    // Page hook can divert to an aside step (e.g. small-case route) before contact details
    if (steps[nextIdx] && steps[nextIdx].getAttribute('data-id') === 'contact' && cfg.interstitial) {
      var aside = cfg.interstitial(answers);
      if (aside && !answers['_seen_' + aside]) {
        answers['_seen_' + aside] = true;
        var ai = indexOfId(aside);
        if (ai > -1) { history_.push(current); show(ai); return; }
      }
    }
    history_.push(current);
    show(nextIdx);
  }

  var history_ = [];
  root.querySelector('.fq-back').addEventListener('click', function () {
    if (history_.length) show(history_.pop());
  });

  // Single-select: click advances. Multi-select: toggle, Continue advances.
  root.querySelectorAll('.fq-opts').forEach(function (group) {
    var name = group.getAttribute('data-name');
    var multi = group.getAttribute('data-type') === 'multi';
    group.querySelectorAll('button').forEach(function (btn) {
      btn.type = 'button';
      btn.addEventListener('click', function () {
        if (!started) { started = true; track('funnel_start'); }
        if (multi) {
          btn.classList.toggle('selected');
          btn.setAttribute('aria-pressed', btn.classList.contains('selected'));
          answers[name] = Array.prototype.map.call(group.querySelectorAll('.selected'), function (b) { return b.getAttribute('data-value'); });
        } else {
          group.querySelectorAll('button').forEach(function (b) { b.classList.remove('selected'); b.setAttribute('aria-pressed', 'false'); });
          btn.classList.add('selected');
          btn.setAttribute('aria-pressed', 'true');
          answers[name] = btn.getAttribute('data-value');
          setTimeout(next, 180);
        }
      });
    });
  });

  root.querySelectorAll('.fq-continue').forEach(function (btn) {
    btn.type = 'button';
    btn.addEventListener('click', function () {
      var group = steps[current].querySelector('.fq-opts');
      var name = group && group.getAttribute('data-name');
      var err = steps[current].querySelector('.fq-error');
      if (name && (!answers[name] || !answers[name].length)) {
        if (err) err.textContent = 'Pick at least one to continue.';
        return;
      }
      if (err) err.textContent = '';
      next();
    });
  });

  // Aside steps can jump to contact or out
  root.querySelectorAll('[data-goto]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      var target = el.getAttribute('data-goto');
      var i = indexOfId(target);
      if (i > -1) { e.preventDefault(); history_.push(current); show(i); }
      if (el.hasAttribute('data-track')) track(el.getAttribute('data-track'));
    });
  });

  var form = root.querySelector('form');
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var err = form.querySelector('.fq-error');
    var fd = new FormData(form);
    if (fd.get('_gotcha')) return; // bot
    var name = (fd.get('name') || '').trim();
    var email = (fd.get('email') || '').trim();
    var phone = (fd.get('phone') || '').trim();
    if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || phone.replace(/\D/g, '').length < 10) {
      err.textContent = 'Please enter your name, a valid email, and a phone number.';
      return;
    }
    err.textContent = '';

    var result = cfg.score(answers);
    var payload = {
      funnel: cfg.name,
      lead_tier: result.tier,
      lead_score: result.score,
      lead_summary: result.summary,
      _subject: cfg.subject(answers, result, name)
    };
    Object.keys(answers).forEach(function (k) {
      if (k.indexOf('_seen_') === 0) return;
      payload[k] = Array.isArray(answers[k]) ? answers[k].join(', ') : answers[k];
    });
    fd.forEach(function (v, k) { if (k !== '_gotcha') payload[k] = v; });
    Object.keys(attribution).forEach(function (k) { payload[k] = attribution[k]; });
    payload._replyto = email;

    var btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Sending...';

    fetch(cfg.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      track('generate_lead', { lead_tier: result.tier, value: result.value || 0, currency: 'USD' });
      var done = root.querySelector('[data-final]');
      var msg = done.querySelector('.fq-thanks');
      if (msg && cfg.thanks) msg.innerHTML = cfg.thanks(result, name.split(' ')[0]);
      history_ = [];
      show(steps.indexOf(done));
      root.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }).catch(function () {
      btn.disabled = false;
      btn.textContent = 'Try Again';
      err.innerHTML = 'Something went wrong sending this. Please call or text <a href="tel:3237619606">(323) 761-9606</a> and we will pick it up from there.';
      track('funnel_error');
    });
  });

  show(0);
})();
