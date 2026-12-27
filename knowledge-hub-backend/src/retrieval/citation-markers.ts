/** 只改写正文中的引用。多意图在汇总前会重排局部编号，不能把代码和链接里的数字当成证据。 */
export function mapCitationMarkers(
  text: string,
  replace: (marker: string, token: string) => string,
) {
  let fence = '';
  return text
    .split('\n')
    .map((line) => {
      const edge = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
      if (fence) {
        if (edge?.startsWith(fence) && line.trim() === edge) fence = '';
        return line;
      }
      if (edge) fence = edge;
      if (edge || /^(?: {4}|\t)/.test(line)) return line;
      let inline = '';
      return line.replace(
        /`+|\[(C?[1-9]\d*)]/g,
        (token, marker: string | undefined, offset: number) => {
          if (line[offset - 1] === '\\') return token;
          if (!marker) {
            if (!inline) inline = token;
            else if (token === inline) inline = '';
            return token;
          }
          const left = line.slice(0, offset);
          const right = line.slice(offset + token.length);
          if (
            inline ||
            !left.trim() ||
            /[![(（=]$/.test(left.trimEnd()) ||
            (/[\w$]$/.test(left) && !/(?:^|\s)[A-Z]$/.test(left)) ||
            !/^(?:$|[\s，。！？、；：,.;:!?）)]|\[C?[1-9]\d*])/.test(right)
          )
            return token;
          return replace(marker, token);
        },
      );
    })
    .join('\n');
}
