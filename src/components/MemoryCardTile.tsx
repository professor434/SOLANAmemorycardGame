import { cn } from '@/lib/utils';

function assetUrl(path: string) {
  return `${import.meta.env.BASE_URL}assets/images/${path}`;
}

export const CARD_BACK_URL = assetUrl('cards/card-back.png');
export const BACKGROUND_URL = assetUrl('background.png');
export const LOGO_URL = assetUrl('logo.png');

export function cardFaceUrl(face: number, set = 'set1') {
  return assetUrl(`cards/${set}_${face}.png`);
}

export function MemoryCardTile({ index, image, matched, disabled, onFlip }: {
  index: number;
  image: string | null;
  matched: boolean;
  disabled: boolean;
  onFlip: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onFlip}
      disabled={disabled || matched || image !== null}
      aria-label={`Card ${index + 1}${matched ? ', matched' : image ? ', revealed' : ''}`}
      aria-pressed={image !== null}
      className={cn(
        'relative aspect-[3/4] w-full max-w-36 rounded-2xl border transition-shadow focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300',
        matched ? 'border-emerald-400 shadow-lg shadow-emerald-500/40' : 'border-indigo-400/70 shadow shadow-indigo-500/20 enabled:hover:shadow-indigo-500/40',
      )}
    >
      <div className="absolute inset-0" style={{ perspective: '1000px' }}>
        <div
          className="absolute inset-0 transition-transform duration-300 motion-reduce:transition-none"
          style={{ transformStyle: 'preserve-3d', transform: image ? 'rotateY(180deg)' : 'rotateY(0deg)' }}
        >
          <div className="absolute inset-0 grid place-items-center rounded-2xl border-2 bg-gradient-to-b from-violet-500 to-violet-900 backface-hidden">
            <img src={CARD_BACK_URL} alt="" className="h-3/4 w-3/4 object-contain" draggable={false} />
          </div>
          <div className="absolute inset-0 grid place-items-center rounded-2xl border-2 bg-slate-950 backface-hidden rotate-y-180">
            {image && <img src={image} alt="" className="h-3/4 w-3/4 object-contain" draggable={false} />}
          </div>
        </div>
      </div>
    </button>
  );
}
