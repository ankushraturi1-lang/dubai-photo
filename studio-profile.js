// Reusable style measurements from the supplied accepted 1165 × 1350 example.
// Never distribute the applicant's personal reference image in the public repository.
export const STUDIO_PROFILE=Object.freeze({
  name:'Leverage Visas accepted portrait',
  width:1165,height:1350,
  headTop:.041,eyes:.356,chin:.684,headHeight:.643,
  center:.5,
  minKB:500,maxKB:1000,dpi:300
});
export const STUDIO_PROMPT=`Edit the applicant's supplied original photograph as a realistic studio head-and-shoulders visa-style portrait. If a second image is supplied, it is a reference for framing and lighting only; never transplant its face, hair, skin colour, clothes or jewellery to the applicant.

PRESERVE IDENTITY: Retain the applicant's actual face, face shape and proportions, eye shape and iris colour, nose, lips, ears, skin tone, hairline, moles, scars, jewellery and existing clothing. Keep their real expression and gaze; don't manufacture a different expression, reshape or beautify the face, change age, remove marks, or add false teeth/eyes. Preserve natural texture. Do not turn or reconstruct facial features.

COMPOSITION: Vertical 1165 × 1350 proportions; centered eye-level frontal portrait; aim for crown about 4–6% down, eye line around 36–40%, chin around 67–70%, and crown-to-chin height about 64% of the frame. Show both shoulders and upper chest; real clothing should extend continuously to the left/right and bottom, with no floating cutout, white strips underneath, or seams. Do not stretch the person or reuse another person's body. Use a pure white background without gradients or shadows.

FINISH: Correct underexposure and neutralize background colour cast. Use soft, even studio light, realistic balanced colour, natural skin texture and tasteful detail enhancement, keeping facial features exactly as captured. No stylizing or cosmetic filters. No labels or guide lines.

IMPORTANT: If the original lacks top-of-head, shoulders, or reliable facial detail, prefer the uncropped original or a new photograph. For a design-review draft only, an AI may continue the same visible garment into missing shoulder or chest area, but never invent a face, hairline, or head shape, and do not pass reconstructed content off as an original photo. A generatively reconstructed portrait is a draft and may not be permitted for visa use; it must be manually compared against the applicant and the applicable submission rules. Match the reference's photographic style, not the reference subject's identity.`;
