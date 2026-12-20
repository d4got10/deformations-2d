// Use the controls and built-in loading histories of the installed series solver.
(() => {
  const preset = new URLSearchParams(location.search).get('preset');
  if (preset === 'uniaxial' && document.getElementById('experiment')) {
    document.getElementById('experiment').value = 'uniaxial-2022-Ia';
  }
  if (!['cycle-ii','fan-meeting'].includes(preset)) return;
  document.addEventListener('DOMContentLoaded', () => {
    const select = (id, text) => {
      const control = document.getElementById(id);
      const option = [...control.options].find(o => o.text.includes(text));
      if (!option) throw Error(text);
      control.value = option.value;
      control.dispatchEvent(new Event('change'));
    };
    const note = document.getElementById('examples');
    if (!note) return;
    try {
      const label = document.createElement('p');
      label.className = 'sub';
      if (preset === 'cycle-ii') {
        select('s-material','Материал 2, ненапряжённая среда');
        select('s-pulse-preset','циклический режим II');
        const horizon = document.getElementById('s-t-end');
        horizon.value = '1.92';
        horizon.dispatchEvent(new Event('change'));
        label.textContent = 'Начальные условия опыта · Материал 2 без преддеформации. Из режима II (2022) взята только история скорости. T = 1,92.';
      } else {
        select('s-pulse-preset','встреча двух непрерывных вееров');
        label.textContent = 'Встреча вееров · Под диаграммой времени и глубины откройте «К взаимодействию», чтобы рассмотреть область численного расчёта.';
      }
      note.after(label);
    } catch (error) {
      note.textContent = 'Не удалось открыть опыт. Проверьте шаблон «' + error.message + '».';
    }
  });
})();
