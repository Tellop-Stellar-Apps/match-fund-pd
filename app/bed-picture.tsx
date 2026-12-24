/**
 * A project drawn as a bed in a garden, from numbers alone.
 *
 *  - Above the ground, {@link Flower}: its height is what the project earns from the pool.
 *  - In the ground, {@link Roots}: each dot is a person, and a root joins every
 *    two people, because every two make a pair. More pairs, more flower.
 *
 * The words beside a picture say the same, so a screen reader skips it.
 */

const WIDTH = 240;
const MIDDLE = WIDTH / 2;

/* ------------------------------------------------------------------------ */
/* Above the ground                                                         */
/* ------------------------------------------------------------------------ */

const SKY = 226;
/** How high the tallest flower stands; the rest of the sky is for its petals. */
const TALLEST = 184;
const PETALS = Array.from({ length: 16 }, (_, at) => at * 22.5);
const LEAF = 'M0 0C8 -15 27 -18 42 -9C31 5 12 8 0 0Z';

/** How high a flower with this share (0 to 1) stands. Even a very small match can be seen. */
function heightOf(share: number): number {
  return Math.max(27, share * TALLEST);
}

/** A place on the stem, from the ground (0) to the flower (1), and the stem's bend there. */
function onStem(height: number, at: number): { readonly x: number; readonly y: number } {
  return { x: MIDDLE + 24 * at * at * (1 - at) * (height / TALLEST), y: SKY - height * at };
}

function stemPath(height: number): string {
  const bend = 8 * (height / TALLEST);
  return `M${MIDDLE} ${SKY}C${MIDDLE} ${SKY - height / 3} ${MIDDLE + bend} ${SKY - (height * 2) / 3} ${MIDDLE} ${SKY - height}`;
}

function Bloom({ share, kind }: { readonly share: number; readonly kind: 'now' | 'would-be' }) {
  const height = heightOf(share);
  const size = 0.3 + 0.9 * Math.sqrt(share);
  const [low, high] = [onStem(height, 0.3), onStem(height, 0.55)];
  const leaf = Math.min(1, height / 110);
  return (
    <g data-bloom={kind}>
      <path className="mf-stem" d={stemPath(height)} />
      {kind === 'now' ? (
        <>
          <path className="mf-leaf" d={LEAF} transform={`translate(${low.x} ${low.y}) scale(${leaf})`} />
          <path className="mf-leaf" d={LEAF} transform={`translate(${high.x} ${high.y}) scale(${-leaf} ${leaf})`} />
        </>
      ) : null}
      <g className="mf-head" transform={`translate(${MIDDLE} ${SKY - height}) scale(${size})`}>
        {PETALS.map((turn) => (
          <ellipse className="mf-petal" cx="0" cy="-20" key={turn} rx="5" ry="11" transform={`rotate(${turn})`} />
        ))}
        <circle className="mf-heart" r="12" />
      </g>
    </g>
  );
}

/**
 * `share` is the flower's height from 0 to 1, and `wouldBe` the height it would
 * reach with the support a person is about to give. With `share` 0 a project
 * with a supporter shows a sprout, and one without shows bare ground.
 */
export function Flower(props: { readonly share: number; readonly sprout: boolean; readonly wouldBe?: number; readonly top?: boolean }) {
  const { share, sprout, wouldBe } = props;
  return (
    <svg aria-hidden="true" className="mf-flower" preserveAspectRatio="xMidYMax meet" viewBox={`0 0 ${WIDTH} ${SKY}`}>
      {props.top === true ? <line className="mf-top" x1="0" x2={WIDTH} y1={SKY - TALLEST} y2={SKY - TALLEST} /> : null}
      {wouldBe !== undefined && wouldBe > share ? <Bloom kind="would-be" share={wouldBe} /> : null}
      {share > 0 ? <Bloom kind="now" share={share} /> : null}
      {share === 0 && sprout ? (
        <g data-bloom="sprout">
          <path className="mf-stem" d={`M${MIDDLE} ${SKY}v-13`} />
          <path className="mf-leaf" d={LEAF} transform={`translate(${MIDDLE} ${SKY - 12}) scale(0.42)`} />
          <path className="mf-leaf" d={LEAF} transform={`translate(${MIDDLE} ${SKY - 12}) scale(-0.42 0.42)`} />
        </g>
      ) : null}
    </svg>
  );
}

/* ------------------------------------------------------------------------ */
/* In the ground                                                            */
/* ------------------------------------------------------------------------ */

const LINE = 27;
const DEEPEST = 62;
const SOIL = LINE + DEEPEST + 6;
/** With more people than this the roots run into each other, so only so many are drawn. */
export const PEOPLE_DRAWN = 16;

export type Person = {
  /** How wide the dot is, for people whose amounts are known: the square root of what they gave. */
  readonly root?: number;
  readonly who?: 'you' | 'would-be';
};

/** People in a row, and a root between every two of them, as thick as the pair counts. */
export function Roots({ people }: { readonly people: readonly Person[] }) {
  const drawn = people.slice(0, PEOPLE_DRAWN);
  const step = WIDTH / Math.max(1, drawn.length);
  const placed = drawn.map((person, at) => ({ ...person, x: step * (at + 0.5), root: person.root ?? 1 }));
  const pairs = placed.flatMap((one, at) => placed.slice(at + 1).map((other) => ({ one, other })));
  const dot = Math.min(6.5, step / 2 - 1);
  return (
    <svg aria-hidden="true" className="mf-roots" preserveAspectRatio="xMidYMin meet" viewBox={`0 0 ${WIDTH} ${SOIL}`}>
      {pairs.map(({ one, other }) => {
        const half = (other.x - one.x) / 2;
        const deep = (half / MIDDLE) * DEEPEST;
        return (
          <path
            className="mf-root"
            d={`M${one.x} ${LINE}A${half} ${deep} 0 0 0 ${other.x} ${LINE}`}
            data-who={one.who === 'would-be' || other.who === 'would-be' ? 'would-be' : undefined}
            key={`${one.x} ${other.x}`}
            strokeWidth={one.root * other.root * 1.1}
          />
        );
      })}
      {placed.map((person) => (
        <circle className="mf-person" cx={person.x} cy={LINE} data-who={person.who} key={person.x} r={dot * person.root} />
      ))}
    </svg>
  );
}
