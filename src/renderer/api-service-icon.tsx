import type { ServiceId } from './plugin-settings';

// Each layer of the PopAct mark has a larger radius at the lower left.
const layerPath = 'M4.6 0H39.4A4.6 4.6 0 0 1 44 4.6V39.4A4.6 4.6 0 0 1 39.4 44H16.5A16.5 16.5 0 0 1 0 27.5V4.6A4.6 4.6 0 0 1 4.6 0Z';

const layers = {
  generation: ['#c4e0fa', '#87bff0', '#408cd6'],
  image: ['#c9f0e6', '#83d7c6', '#31a18e'],
  video: ['#ffe0d2', '#ffa994', '#e46661']
} satisfies Record<ServiceId, [string, string, string]>;

export function ApiServiceIcon({ service, inCard }: { service: ServiceId; inCard?: boolean }) {
  return <svg aria-hidden="true" viewBox="2 2 44 44" className={inCard ? 'pointer-events-none row-span-2 size-12' : 'size-10 shrink-0'}>
    {layers[service].map((fill, index) =>
      <path key={fill} fill={fill} d={layerPath}
        transform={`translate(${2 + index * 9} ${2 + index * 1.5}) scale(${(44 - index * 10.5) / 44})`} />)}
    {service === 'generation' && <g fill="white">
      <path d="M30.8 9Q31.5 8.6 32.2 9L37.5 11.9Q38.1 12.2 37.5 12.5L32.2 15.4Q31.5 15.8 30.8 15.4L25.5 12.5Q24.9 12.2 25.5 11.9Z" />
      <path d="M24.5 14.2Q24.5 13.5 25.1 13.8L30.3 16.7Q30.8 17 30.8 17.6V23.4Q30.8 24.1 30.2 23.8L25.2 21Q24.5 20.6 24.5 19.8Z" />
      <path d="M38.5 14.2Q38.5 13.5 37.9 13.8L32.7 16.7Q32.2 17 32.2 17.6V23.4Q32.2 24.1 32.8 23.8L37.8 21Q38.5 20.6 38.5 19.8Z" />
    </g>}
    {service === 'image' && <g fill="white">
      <circle cx="27.7" cy="13.1" r="2.2" />
      <path d="M24.8 20 28 16.8Q28.8 16 29.6 16.8L31 18.2 34.8 13.7Q35.6 12.7 36.4 13.7L38.7 16.8Q39 17.2 39 17.8V20.5Q39 21.5 38 21.5H25.5Q23.5 21.5 24.8 20Z" />
    </g>}
    {service === 'video' && <path fill="white" d="M27.5 11.5Q27.5 9.3 29.4 10.4L38 15.4Q39.8 16.5 38 17.6L29.4 22.6Q27.5 23.7 27.5 21.5Z" />}
  </svg>;
}
