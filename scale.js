// A ruler over a magnified picture, in real lengths on the paper.
export function scaleBar(element, micron) {
  element.hidden = !micron
  if (!micron) return
  // The longest round length which fits.
  const most = micron * 130, power = 10 ** Math.floor(Math.log10(most)), size = [5, 2, 1].find(v => v * power <= most) * power
  element.style.width = size / micron + 'px'
  const text = size >= 1000 ? size / 1000 + ' mm' : Number(size.toPrecision(1)) + ' µm'
  if (element.textContent !== text) element.textContent = text
}
