/** 等别的页面里的事做完时用：一段一段地等，点「不等了」马上停。wait 返回 true 表示被叫停了。 */
export function stoppableWait(): { stop: () => void; wait: (ms: number) => Promise<boolean> } {
  let stop = () => {};
  const stopped = new Promise<boolean>((resolve) => {
    stop = () => resolve(true);
  });
  return {
    stop: () => stop(),
    wait: (ms) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const slept = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      });
      return Promise.race([stopped, slept]).finally(() => clearTimeout(timer));
    },
  };
}
