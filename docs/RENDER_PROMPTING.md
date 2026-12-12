# How LandMath briefs the image model

Rules for `src/lib/render/brief.ts`, `look.ts` and `massing.ts`. Read this before
changing any wording sent to the image model. Last reviewed December 2026
against GPT-Image-2.6.

## Where the rules come from

- OpenAI, "GPT Image Generation Models Prompting Guide" (cookbook, April 2026):
  https://developers.openai.com/cookbook/examples/multimodal/image-gen-models-prompting-guide
- OpenAI, "GPT-Image-2.6 prompting guide":
  https://developers.openai.com/api/docs/guides/image-prompting?model=gpt-image-2.6
- Architecture practice (Studio Matrx, Rendair, Gendo, Axoworks write-ups): the
  massing model is the ground truth; when a view is wrong, fix the model, then
  the words.
- Our own failures, listed at the bottom.

## The rules

1. **Geometry comes from a picture, the look comes from words.** Every view is
   an edit of a block model drawn from that view's camera (`massing.ts`). The
   brief asks to "preserve its exact layout, proportions and perspective",
   which is OpenAI's wording for sketch-to-render.
2. **Number each input image and give it one job.** Image 1 is geometry. Image
   2 (an earlier render of the same design) is the look. A prompt that only
   describes the scene lets the model treat references as loose inspiration.
3. **Split every instruction about an input into KEEP and CHANGE.** Keep:
   outline, storeys, roof form, door positions, lot outline, streets, slope.
   Change: every flat model surface becomes a real material.
4. **Order: inputs, scene, subject, details, this view, constraints.** The
   closing checklist repeats the few things that go wrong most.
5. **One character sheet per design, repeated word for word in every view.**
   `characterSheet()` in `look.ts` produces it. Nothing that depends on the
   camera may go in it. The guides say to repeat a recurring subject's details
   every time and add "do not redesign"; "same as before" alone drifts.
6. **The sheet outranks the earlier photo.** If an earlier render drifted, the
   next view must not inherit the drift.
7. **Variety comes from the seed, never from the model.** `designLook(style,
   seed)` picks wall finish, accent, frames, garage doors, front door, entry,
   window pattern, paving, planting and light. The seed is the property key
   plus the person's "Shuffle look" count, so two properties in the same style
   differ and one property stays the same until the person shuffles.
8. **Finishes vary; shape never does.** Size, storeys, roof form, garage and
   door positions come from the plan. Adding a look option must not imply a
   different shape.
9. **Colour-code the model and name the colours.** Blue panelled rectangles are
   garage doors, brown is the front door, pale blue panels are rear sliding
   doors. Grey doors were read as wall or glass.
10. **State counts and positions against the whole building.** "3 garage doors
    at the left end; reading left to right: garage, living part, wing."
11. **Say what is not in the picture.** The rear view lists no street, car,
    driveway, garage door or front door, and treats the front photo as a
    material sample only.
12. **Ask for a real photograph and exclude stylisation** (no dramatic colour
    grading, no text or plan drawings).
13. **Omit `input_fidelity`** on edits for GPT-Image-2.6. Sizes are multiples
    of 16.

14. **Levels come from one place.** `siteGrades()` in `massing.ts` works out the
    main-floor level, the garage floor, how much base wall shows at each end
    and where a lower level opens to daylight. The model draws from it and the
    brief quotes it, so the words can never describe a different building.
15. **Describe a slope by what it does to the building.** "8 ft higher on the
    right" got a flat lawn. "5 ft of base wall at the left end tapering to
    nothing at the right; garage floor 3 ft below the front door" is something
    the model can draw. Never add "keep the slope modest": it flattens the site.
16. **Say how many levels each face shows.** "Two storeys" is true of the
    street face and false of the garden face of a walk-out house.
17. **In an angled view, name the walls by left and right** and say what is on
    each, including what is not ("the end wall has windows and nothing else").
18. **No blank walls on the model.** A blank wall is where the image model puts
    whatever it thinks is missing, usually a garage door.

## When a picture is wrong

Fix in this order: the plan (`site-plan.ts`), the block model (`massing.ts`),
then the brief. A prompt cannot rescue a model that shows the wrong thing.

## Failures this has already fixed

| What happened | Cause | Fix |
| --- | --- | --- |
| Garage drawn as a separate building; no front door, or two | Nothing said otherwise | Explicit lines and checklist |
| House drawn as one rectangle when the plan was an L | Brief described a bar; no geometry image | Block model per view; L-shape named |
| Garage doors vanished when the style changed | Grey door panels read as wall or glass; style text described an all-glass front | Blue panelled doors, exact count, "required whatever the style" |
| Rear garden view came out as the front | The front render was the look reference and got copied | Front photo demoted to material sample; rear model has its own glass doors and terrace |
| Garage in the middle of the house | With a side wing, the garage sat at the wing end of the main block | Plan puts the garage at the end away from the wing; brief reads the street face in order |
| Rear view of a walk-out house showed two storeys on flat lawn | Model put the glass doors on the main floor and left the lower level blank; brief said "two storeys" | Walk-out doors on the lowest level in the model; brief counts the levels on that face |
| Side-street view put the garage doors on the wrong wall | End wall was blank on the model; brief gave no left or right; front photo was the look reference | Windows on the end wall; brief names each wall by left/right |
| Sloping lots rendered flat | Slope given only as a number, followed by "keep it modest"; garage doors drawn up on the base wall | Darker base band on the model, garage at driveway level, slope written as visible consequences |
| Every house in a style looked the same | One fixed material description per style | Seeded look per property, plus Shuffle look |

## Not yet tried

- Markup overlay (a transparent PNG of circles on image 1) to point at the
  garage doors. Worth trying if door count still drifts.
- A dedicated material board as image 2 for the first view, so the first
  render has a look reference too.
- Region-specific looks outside the Pacific Northwest. The planting and
  finishes lists are Northwest-flavoured.
