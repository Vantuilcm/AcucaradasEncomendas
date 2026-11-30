// M247: isolated post-login document requirements. Not an eligibility gate.
export function getCourierDocumentPolicy(vehicleType: unknown) {
  switch (vehicleType) {
    case 'motorcycle':
    case 'car':
    case 'bicycle':
      return { cpf: true, selfie: true, cnh: true, plate: true,
        vehicleDocument: true, insurance: false, classificationReviewRequired: false } as const;
    case 'electric_bicycle':
      return { cpf: true, selfie: true, cnh: false, plate: false,
        vehicleDocument: false, insurance: false, classificationReviewRequired: true } as const;
    default:
      return null;
  }
}
