import { jsPDF } from 'jspdf';
import type { LandlordProfile, MediaPhoto, Property, Unit } from '../types/assetTrack';
import { formatIndianComma, formatINR } from './formatters';
import { getShareablePropertyMapUrl } from './googleMaps';

function pdfRupees(amount: number): string {
  const abs = Math.max(0, Math.round(amount));
  return `Rs. ${abs === 0 ? '0' : formatIndianComma(abs)}`;
}

function getImageDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () =>
      resolve({
        width: img.naturalWidth || img.width || 4,
        height: img.naturalHeight || img.height || 3,
      });
    img.onerror = () => resolve({ width: 4, height: 3 });
    img.src = dataUrl;
  });
}

function detectJsPdfFormat(mimeType: string, dataUrl: string): 'JPEG' | 'PNG' | 'WEBP' {
  if (mimeType === 'image/png' || dataUrl.startsWith('data:image/png')) return 'PNG';
  if (mimeType === 'image/webp' || dataUrl.startsWith('data:image/webp')) return 'WEBP';
  return 'JPEG';
}

export function buildEnquiryListingText(params: {
  property: Property;
  unit?: Unit | null;
  unitsInProperty?: Unit[];
  landlordProfile: LandlordProfile;
  prospectName?: string;
  customNote?: string;
  photoCount?: number;
}): string {
  const { property, unit, unitsInProperty = [], landlordProfile, prospectName, customNote, photoCount = 0 } =
    params;

  const greeting = prospectName?.trim()
    ? `Hi ${prospectName.trim()},`
    : 'Hello,';

  const lines: string[] = [
    greeting,
    '',
    unit
      ? `Here are the details & photos for *${unit.unitCode} (${unit.title})* at *${property.name}*:`
      : `Here are the rental details & photos for *${property.name}*:`,
    '',
    `Location: ${[property.locality, property.city].filter(Boolean).join(', ')}`,
  ];

  if (property.address?.trim()) {
    lines.push(`Address: ${property.address.trim()}`);
  }
  const mapUrl = getShareablePropertyMapUrl(property);
  if (mapUrl) {
    lines.push(`Google Maps: ${mapUrl}`);
  }
  lines.push(`Type: ${property.propertyType}`);

  if (unit) {
    lines.push('');
    lines.push(`Monthly Rent: ${formatINR(unit.monthlyRent)}`);
    if (unit.monthlyMaintenance > 0) {
      lines.push(`Monthly Maintenance: ${formatINR(unit.monthlyMaintenance)}`);
    }
    if (unit.securityDeposit > 0) {
      lines.push(`Security Deposit: ${formatINR(unit.securityDeposit)}`);
    }
    lines.push(
      `Availability: ${unit.status === 'vacant' ? 'Available now' : 'Currently occupied (upcoming enquiry)'}`
    );
  } else if (unitsInProperty.length > 0) {
    const vacantUnits = unitsInProperty.filter((u) => u.status === 'vacant');
    const showcase = vacantUnits.length > 0 ? vacantUnits : unitsInProperty;
    lines.push('');
    lines.push(
      vacantUnits.length > 0
        ? `Available Units (${vacantUnits.length}):`
        : `Units in Estate (${unitsInProperty.length}):`
    );
    for (const u of showcase.slice(0, 6)) {
      const maintPart = u.monthlyMaintenance > 0 ? ` + ${formatINR(u.monthlyMaintenance)} maint.` : '';
      lines.push(`- ${u.unitCode} (${u.title}): ${formatINR(u.monthlyRent)}/mo${maintPart}`);
    }
  }

  if (customNote?.trim()) {
    lines.push('');
    lines.push(`Note: ${customNote.trim()}`);
  }

  if (photoCount > 0) {
    lines.push('');
    lines.push(`Attached: ${photoCount} property/unit ${photoCount === 1 ? 'photo' : 'photos'}.`);
  }

  lines.push('');
  lines.push(`Regards,`);
  lines.push(landlordProfile.name || 'Property Owner');

  return lines.join('\n');
}

export async function generateEnquiryBrochurePdf(params: {
  property: Property;
  unit?: Unit | null;
  unitsInProperty?: Unit[];
  photos: MediaPhoto[];
  landlordProfile: LandlordProfile;
  prospectName?: string;
  customNote?: string;
}): Promise<{ blob: Blob; fileName: string; file: File }> {
  const { property, unit, unitsInProperty = [], photos, landlordProfile, prospectName, customNote } = params;

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 14;
  const contentW = pageW - margin * 2;

  // Header band
  pdf.setFillColor(15, 23, 42);
  pdf.rect(0, 0, pageW, 34, 'F');
  pdf.setTextColor(255, 255, 255);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(17);
  const titleText = unit
    ? `${property.name} — ${unit.unitCode}`
    : property.name;
  pdf.text(titleText.slice(0, 58), margin, 14);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(10);
  pdf.setTextColor(203, 213, 225);
  const subtitle = unit
    ? `${unit.title} · ${[property.locality, property.city].filter(Boolean).join(', ')}`
    : `${property.propertyType} · ${[property.locality, property.city].filter(Boolean).join(', ')}`;
  pdf.text(subtitle.slice(0, 82), margin, 21);

  pdf.setFontSize(8.5);
  pdf.setTextColor(148, 163, 184);
  const preparedLine = prospectName?.trim()
    ? `Prepared for ${prospectName.trim()} · Shared by ${landlordProfile.name || 'Property Owner'}`
    : `Rental Enquiry Brochure · Shared by ${landlordProfile.name || 'Property Owner'}`;
  pdf.text(preparedLine.slice(0, 92), margin, 28);

  let y = 42;

  // Summary Info Card
  const mapUrl = getShareablePropertyMapUrl(property);
  pdf.setFillColor(248, 250, 252);
  pdf.setDrawColor(226, 232, 240);
  const cardHeight = (unit ? 34 : 28) + (mapUrl ? 7 : 0);
  pdf.roundedRect(margin, y, contentW, cardHeight, 3, 3, 'FD');

  pdf.setTextColor(15, 23, 42);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10.5);
  pdf.text('Property & Rental Details', margin + 4, y + 7);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9);
  pdf.setTextColor(71, 85, 105);
  const addressText = property.address?.trim()
    ? property.address.trim()
    : [property.locality, property.city].filter(Boolean).join(', ');
  const wrappedAddr = pdf.splitTextToSize(`Address: ${addressText}`, contentW - 8) as string[];
  pdf.text(wrappedAddr.slice(0, 2), margin + 4, y + 13);

  const metricsOffset = mapUrl ? 7 : 0;
  if (mapUrl) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    pdf.setTextColor(29, 78, 216);
    const mapDisplay = `Google Maps: ${mapUrl.length > 78 ? `${mapUrl.slice(0, 75)}...` : mapUrl}`;
    pdf.textWithLink(mapDisplay, margin + 4, y + 21, { url: mapUrl });
  }

  if (unit) {
    const metricsY = y + 23 + metricsOffset;
    const cols = [
      { label: 'MONTHLY RENT', value: pdfRupees(unit.monthlyRent) },
      { label: 'MAINTENANCE', value: unit.monthlyMaintenance > 0 ? pdfRupees(unit.monthlyMaintenance) : 'Included' },
      { label: 'SECURITY DEPOSIT', value: unit.securityDeposit > 0 ? pdfRupees(unit.securityDeposit) : 'On Discussion' },
      { label: 'AVAILABILITY', value: unit.status === 'vacant' ? 'Available Now' : 'Occupied' },
    ];
    const colW = (contentW - 8) / cols.length;
    cols.forEach((c, idx) => {
      const cx = margin + 4 + idx * colW;
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7);
      pdf.setTextColor(100, 116, 139);
      pdf.text(c.label, cx, metricsY);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(9.5);
      pdf.setTextColor(15, 23, 42);
      pdf.text(c.value, cx, metricsY + 5);
    });
  } else if (unitsInProperty.length > 0) {
    const vacantCount = unitsInProperty.filter((u) => u.status === 'vacant').length;
    const minRent = Math.min(...unitsInProperty.map((u) => u.monthlyRent));
    const maxRent = Math.max(...unitsInProperty.map((u) => u.monthlyRent));
    const rentRange =
      minRent === maxRent ? pdfRupees(minRent) : `${pdfRupees(minRent)} - ${pdfRupees(maxRent)}`;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.setTextColor(15, 23, 42);
    pdf.text(
      `Units: ${unitsInProperty.length} total (${vacantCount} available)   ·   Rent Range: ${rentRange}/mo`,
      margin + 4,
      y + 23 + metricsOffset
    );
  }

  y += cardHeight + 6;

  if (customNote?.trim()) {
    pdf.setFillColor(239, 246, 255);
    pdf.setDrawColor(191, 219, 254);
    const wrappedNote = pdf.splitTextToSize(`Owner Note: ${customNote.trim()}`, contentW - 8) as string[];
    const noteH = Math.max(12, wrappedNote.length * 4.5 + 6);
    pdf.roundedRect(margin, y, contentW, noteH, 2.5, 2.5, 'FD');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(30, 58, 138);
    pdf.text(wrappedNote, margin + 4, y + 6);
    y += noteH + 6;
  }

  // Photos Gallery
  if (photos.length > 0) {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11);
    pdf.setTextColor(15, 23, 42);
    pdf.text(`Property & Unit Photos (${photos.length})`, margin, y + 3);
    y += 7;

    const gap = 5;
    const cellW = (contentW - gap) / 2;
    const imgBoxH = 56;
    const captionH = 7;
    const cellH = imgBoxH + captionH + 3;

    for (let i = 0; i < photos.length; i += 1) {
      const photo = photos[i];
      const col = i % 2;
      if (col === 0 && y + cellH > pageH - 16) {
        pdf.addPage();
        y = 16;
      }

      const cx = margin + col * (cellW + gap);
      const cy = y;

      pdf.setFillColor(248, 250, 252);
      pdf.setDrawColor(226, 232, 240);
      pdf.roundedRect(cx, cy, cellW, cellH, 2.5, 2.5, 'FD');

      try {
        const dims = await getImageDimensions(photo.dataUrl);
        const boxPad = 1.5;
        const maxW = cellW - boxPad * 2;
        const maxH = imgBoxH - boxPad * 2;
        const ratio = Math.min(maxW / dims.width, maxH / dims.height);
        const drawW = dims.width * ratio;
        const drawH = dims.height * ratio;
        const drawX = cx + boxPad + (maxW - drawW) / 2;
        const drawY = cy + boxPad + (maxH - drawH) / 2;
        const fmt = detectJsPdfFormat(photo.mimeType, photo.dataUrl);
        pdf.addImage(photo.dataUrl, fmt, drawX, drawY, drawW, drawH, undefined, 'FAST');
      } catch {
        // Skip broken image gracefully
      }

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8.5);
      pdf.setTextColor(30, 41, 59);
      const label =
        photo.caption?.trim() ||
        (photo.targetType === 'property' ? 'Property Exterior' : `Unit Photo ${i + 1}`);
      pdf.text(label.slice(0, 38), cx + 3, cy + imgBoxH + 5);

      if (col === 1 || i === photos.length - 1) {
        y += cellH + gap;
      }
    }
  }

  // Footer
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  pdf.setTextColor(100, 116, 139);
  pdf.text(
    `Shared via Asset Track Cloud · ${landlordProfile.name || 'Property Owner'}`,
    margin,
    pageH - 8
  );

  const slug = `${property.name}${unit ? `-${unit.unitCode}` : ''}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 42);
  const fileName = `Rental-Enquiry-${slug || 'property'}.pdf`;
  const blob = pdf.output('blob');
  const file = new File([blob], fileName, { type: 'application/pdf' });

  return { blob, fileName, file };
}
