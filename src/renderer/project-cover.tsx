import { useEffect, useRef, useState } from 'react';
import { BoxIcon } from 'lucide-react';
import { cacheCover, cachedCover } from './project-cover-cache';

export function ProjectCover({ projectId }: { projectId: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<string>();

  useEffect(() => {
    let mounted = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      const cached = cachedCover(projectId);
      if (cached) {
        setImage(cached);
        return;
      }
      void window.studio.readProjectCover(projectId).then(saved => {
        if (mounted && saved) {
          cacheCover(projectId, saved);
          setImage(saved);
        }
      }).catch(() => {});
    }, { rootMargin: '160px' });
    observer.observe(host.current!);
    return () => { mounted = false; observer.disconnect(); };
  }, [projectId]);

  return <div ref={host} aria-hidden="true" className="relative grid aspect-video place-items-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
    {image ? <img className="absolute inset-0 size-full object-cover object-center" src={image} loading="lazy" decoding="async" alt="" /> : <BoxIcon />}
  </div>;
}
