// =====================================================
// Generación de PDFs — Camiones Rosita
// =====================================================

function addImageFitted(doc, dataUrl, x, y, maxW, maxH) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const ratio = Math.min(maxW / img.width, maxH / img.height);
      const drawW = img.width * ratio;
      const drawH = img.height * ratio;
      const offsetX = x + (maxW - drawW) / 2;
      const offsetY = y + (maxH - drawH) / 2;
      doc.addImage(dataUrl, 'JPEG', offsetX, offsetY, drawW, drawH);
      resolve();
    };
    img.onerror = () => resolve();
    img.src = dataUrl;
  });
}

// 1. PDF Multipágina de Autorización de Chofer + Carpeta de Documentos
async function generateDriverAuthorizationPDF(driver, truckLabel) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = 210;
  const margin = 14;
  const contentW = pageW - margin * 2;

  // Página 1: Ficha Resumen
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageW, 28, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text('SOLICITUD DE AUTORIZACIÓN DE INGRESO A FAENA', margin, 12);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Camiones Rosita  |  ${driver.faena || 'Faena Norte'}  |  ${driver.group}`, margin, 20);

  let y = 36;
  doc.setTextColor(15, 23, 42);
  doc.setFillColor(241, 245, 249);
  doc.roundedRect(margin, y, contentW, 52, 2, 2, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('ANTECEDENTES DEL CONDUCTOR', margin + 4, y + 8);
  doc.setFontSize(9.5);

  const row = (lbl, val, x, posY) => {
    doc.setFont('helvetica', 'bold');
    doc.text(`${lbl}:`, x, posY);
    doc.setFont('helvetica', 'normal');
    doc.text(String(val || '—'), x + 36, posY);
  };

  const lx = margin + 4;
  const rx = margin + contentW / 2 + 2;
  row('Nombre', driver.name, lx, y + 16);
  row('RUT', driver.rut, lx, y + 23);
  row('Teléfono', driver.phone || 'No informado', lx, y + 30);
  row('Grupo', driver.group, lx, y + 37);
  row('Camión', truckLabel || 'Por asignar', lx, y + 44);

  row('Venc. Licencia', formatDateCL(driver.licenseExpiry) || '—', rx, y + 16);
  row('Inicio Contrato', formatDateCL(driver.contractStart) || '—', rx, y + 23);
  row('Término Contrato', formatDateCL(driver.contractEnd) || '—', rx, y + 30);
  row('Psicosensotécnico', formatDateCL(driver.psychoExpiry) || '—', rx, y + 37);
  row('Observaciones', (driver.notes || 'Ninguna').slice(0, 32), rx, y + 44);

  // Checklist de documentos incluidos
  y += 60;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('DOCUMENTACIÓN ADJUNTA EN ESTE ARCHIVO', margin, y);
  y += 6;

  const docCatalog = [
    { key: 'idFront', label: 'Cédula de Identidad (Frente)' },
    { key: 'idBack', label: 'Cédula de Identidad (Reverso)' },
    { key: 'license', label: 'Licencia de Conducir' },
    { key: 'background', label: 'Certificado de Antecedentes' },
    { key: 'drivingRecord', label: 'Hoja de Vida del Conductor' },
    { key: 'cv', label: 'Currículum Vitae' },
    { key: 'psycho', label: 'Examen Psicosensotécnico' }
  ];

  const attached = [];
  const linkedOnly = [];
  doc.setFontSize(9.5);
  docCatalog.forEach((d) => {
    const has = Boolean(driver.docs && driver.docs[d.key]);
    doc.setFont('helvetica', has ? 'bold' : 'normal');
    doc.setTextColor(has ? 5 : 148, has ? 150 : 163, has ? 105 : 184);
    doc.text(has ? `[OK] ${d.label}` : `[Pendiente] ${d.label}`, margin + 2, y);
    y += 6.5;
    if (!has) return;
    // Copia comprimida guardada para el PDF; o data URL antigua
    const stored = driver.docsPdf && driver.docsPdf[d.key];
    const legacy = String(driver.docs[d.key] || '').startsWith('data:image/') ? driver.docs[d.key] : '';
    const data = stored || legacy;
    if (data) attached.push({ label: d.label, data });
    else linkedOnly.push(d.label);
  });

  // Páginas siguientes: 2 documentos por página para lectura nítida
  for (let i = 0; i < attached.length; i += 2) {
    doc.addPage();
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, pageW, 14, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(`${driver.name} (${driver.rut}) — Respaldo Documental`, margin, 9.5);

    const slice = attached.slice(i, i + 2);
    for (let j = 0; j < slice.length; j++) {
      const boxY = 22 + j * 134;
      const boxH = 126;
      doc.setDrawColor(203, 213, 225);
      doc.rect(margin, boxY, contentW, boxH);
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, boxY, contentW, 9, 'F');
      doc.setTextColor(15, 23, 42);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.text(slice[j].label, margin + 4, boxY + 6);
      await addImageFitted(doc, slice[j].data, margin + 3, boxY + 11, contentW - 6, boxH - 14);
    }
  }

  // Documentos que existen pero no son imágenes (PDF/Word/Excel): se avisa en el PDF
  if (linkedOnly.length) {
    doc.addPage();
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, pageW, 14, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(`${driver.name} (${driver.rut}) — Documentos adjuntos`, margin, 9.5);
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    let ly = 28;
    doc.text('Los siguientes documentos están adjuntos en la ficha digital:', margin, ly);
    ly += 8;
    linkedOnly.forEach((label) => {
      doc.text(`• ${label}`, margin + 2, ly);
      ly += 7;
    });
    ly += 4;
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Ábrelos desde la app (Administrador → Choferes → Ver / Editar).', margin, ly);
  }

  const safeName = (driver.name || 'Conductor').replace(/[^a-zA-Z0-9]/g, '_');
  const filename = `Autorizacion_${safeName}_${driver.rut || 'SR'}.pdf`;
  doc.save(filename);
  return filename;
}

// 2. PDF Nómina de Pasajes Santiago <-> Copiapó
function generateFlightsPDF(flights, driversMap, groupFilter) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = 297;
  const margin = 14;

  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageW, 22, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(`NÓMINA DE PASAJES AÉREOS (SCL ↔ CPO) — ${groupFilter === 'all' ? 'TODOS LOS GRUPOS' : groupFilter.toUpperCase()}`, margin, 14);

  let y = 32;
  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y - 6, pageW - margin * 2, 9, 'F');
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');

  const cols = [margin + 2, margin + 28, margin + 96, margin + 130, margin + 206];
  doc.text('Grupo', cols[0], y);
  doc.text('Chofer', cols[1], y);
  doc.text('N° Reserva', cols[2], y);
  doc.text('Ida (Santiago → Copiapó)', cols[3], y);
  doc.text('Regreso (Copiapó → Santiago)', cols[4], y);

  y += 8;
  doc.setFont('helvetica', 'normal');
  flights.forEach((f) => {
    if (y > 190) {
      doc.addPage();
      y = 20;
    }
    const drv = driversMap[f.driverId];
    const grp = f.group || (drv ? drv.group : '—');
    const name = drv ? drv.name : (f.driverName || 'Chofer');
    doc.text(grp, cols[0], y);
    doc.text(name.slice(0, 32), cols[1], y);
    doc.text(f.reservationCode || '—', cols[2], y);
    doc.text(`${formatDateCL(f.outboundDate) || f.outboundDate || '—'}  ${f.outboundTime || ''}`, cols[3], y);
    doc.text(`${formatDateCL(f.returnDate) || f.returnDate || '—'}  ${f.returnTime || ''}`, cols[4], y);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + 2.5, pageW - margin, y + 2.5);
    y += 8;
  });

  doc.save(`Nomina_Pasajes_${groupFilter.replace(/\s+/g, '_')}.pdf`);
}

// 3. PDF Operatividad y Mantenciones de Camiones
function generateTrucksPDF(trucks) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = 297;
  const margin = 14;

  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageW, 22, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('CERTIFICADO DE OPERATIVIDAD Y MANTENCIONES DE FLOTA — CAMIONES ROSITA', margin, 14);

  let y = 32;
  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y - 6, pageW - margin * 2, 9, 'F');
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');

  const cols = [margin + 2, margin + 28, margin + 56, margin + 88, margin + 122, margin + 158, margin + 195, margin + 230];
  doc.text('Sigla', cols[0], y);
  doc.text('Patente', cols[1], y);
  doc.text('SOAP', cols[2], y);
  doc.text('Perm. Circ.', cols[3], y);
  doc.text('Rev. Técnica', cols[4], y);
  doc.text('Últ. Mant.', cols[5], y);
  doc.text('Próx. Mant.', cols[6], y);
  doc.text('Detalle Última', cols[7], y);

  y += 8;
  doc.setFont('helvetica', 'normal');
  trucks.forEach((t) => {
    if (y > 190) {
      doc.addPage();
      y = 20;
    }
    const lastM = (t.maintenances && t.maintenances[0]) || null;
    const nextDate = lastM ? addMonthsISO(lastM.date, 2) : '';

    doc.text(t.code, cols[0], y);
    doc.text(t.plate, cols[1], y);
    doc.text(formatDateCL(t.soapExpiry) || '—', cols[2], y);
    doc.text(formatDateCL(t.permitExpiry) || '—', cols[3], y);
    doc.text(formatDateCL(t.rtExpiry) || '—', cols[4], y);
    doc.text(lastM ? formatDateCL(lastM.date) : 'Sin reg.', cols[5], y);
    doc.text(nextDate ? formatDateCL(nextDate) : '—', cols[6], y);
    doc.text(lastM ? lastM.description.slice(0, 26) : '—', cols[7], y);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + 2.5, pageW - margin, y + 2.5);
    y += 8;
  });

  doc.save(`Operatividad_Flota_Camiones_Rosita.pdf`);
}
