'use client'

import { Suspense, useEffect, useState, useRef } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import MainLayout from '@/components/layout/MainLayout'
import { supabase } from '@/lib/supabase'
import { formatCurrency, getLocalDateString, formatTorontoDate } from '@/lib/utils'
import { FileText, Plus, Search, Download, Trash2, Upload } from 'lucide-react'
import { generateInvoicePDF } from '@/lib/generateInvoicePDF'
import JSZip from 'jszip'
import { generateCreditMemoPDF } from '@/lib/generateCreditMemoPDF'
import * as XLSX from 'xlsx'
import { logActivity } from '@/lib/activityLog'
import UndoToast from '@/components/UndoToast'

interface Customer {
  id: string
  company_name: string
  warehouse_address: string
  city: string
  province: string
  postal_code: string
  payment_terms: string
  currency: string
}

interface MaterialItem {
  id: string
  item_no: string
  name: string
  unit: string
  cost: number
  item_type: 'raw_material' | 'packaging'
}

interface InvoiceLineItem {
  item_id: string
  item_type: 'raw_material' | 'packaging'
  item_no: string
  name: string
  unit: string
  base_unit?: string
  weight_per_unit_kg?: number | null
  unit_price: number
  qty: number
  total: number
}

const CONTAINER_UNITS = ['drum', 'pail', 'gallon'] // need a manual kg-per-unit weight
const DIRECT_WEIGHT_UNITS = ['kg'] // already a weight unit, no conversion needed
const ALT_UNITS = [...DIRECT_WEIGHT_UNITS, ...CONTAINER_UNITS]

interface Invoice {
  id: string
  invoice_no: string
  customer_id: string
  issued_at: string
  status: string
  subtotal_cad: number
  tax_rate: number
  tax_amount_cad: number
  total_cad: number
  currency: string
  notes: string
  po_number: string
  wire_fee?: number
  received_amount?: number
  customers?: {
    company_name: string
    warehouse_address: string
    city: string
    province: string
    postal_code: string
    payment_terms: string
  }
}

interface CreditMemo {
  id: string
  memo_no: string
  customer_id: string
  issued_at: string
  status: string
  applied_date?: string
  subtotal_cad: number
  tax_rate: number
  tax_amount_cad: number
  total_cad: number
  notes: string
  po_number: string
  customers?: {
    company_name: string
    warehouse_address: string
    city: string
    province: string
    postal_code: string
    payment_terms: string
  }
}

function InvoicesContent() {
  const searchParams = useSearchParams()
  const router = useRouter()

  function resolveTab(params: ReturnType<typeof useSearchParams>): 'invoices' | 'credit_memos' | 'invoices_us' {
    const t = params.get('tab')
    if (t === 'invoices' || t === 'credit_memos' || t === 'invoices_us') return t
    return 'invoices'
  }

  const [cadInvoices, setCadInvoices] = useState<Invoice[]>([])
  const [usdInvoices, setUsdInvoices] = useState<Invoice[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [materials, setMaterials] = useState<MaterialItem[]>([])
  const [loading, setLoading] = useState(true)
  const [showPaymentModal, setShowPaymentModal] = useState(false)
  const [paymentInfo, setPaymentInfo] = useState({ invoiceId: '', date: getLocalDateString() })
  const [showDeliveryModal, setShowDeliveryModal] = useState(false)
  const [deliveryInfo, setDeliveryInfo] = useState({ invoiceId: '', date: getLocalDateString() })
  const [search, setSearch] = useState('')
  const [filterCustomer, setFilterCustomer] = useState('')
  const [filterStatus, setFilterStatus] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [activeTab, setActiveTab] = useState<'invoices' | 'credit_memos' | 'invoices_us'>(() => resolveTab(searchParams))

  // ── Credit Memo state ──
  const [creditMemos, setCreditMemos] = useState<CreditMemo[]>([])
  const [cmSearch, setCmSearch] = useState('')
  const [cmFilterCustomer, setCmFilterCustomer] = useState('')
  const [cmFilterStatus, setCmFilterStatus] = useState('')
  const [showAppliedModal, setShowAppliedModal] = useState(false)
  const [appliedInfo, setAppliedInfo] = useState({ memoId: '', date: getLocalDateString() })
  const [showCmModal, setShowCmModal] = useState(false)
  const [editCm, setEditCm] = useState<CreditMemo | null>(null)
  const [cmSelectedCustomer, setCmSelectedCustomer] = useState<Customer | null>(null)
  const [cmLineItems, setCmLineItems] = useState<InvoiceLineItem[]>([])
  const [cmForm, setCmForm] = useState({ customer_id: '', issued_at: getLocalDateString(), po_number: '', tax_rate: '13', notes: '', applied_date: '', memo_no: '' })

  const [showImportModal, setShowImportModal] = useState(false)
  const [importRows, setImportRows] = useState<any[]>([])
  const [importStatus, setImportStatus] = useState<string>('')
  const [importing, setImporting] = useState(false)
  const importFileRef = useRef<HTMLInputElement>(null)

  const [showCmImportModal, setShowCmImportModal] = useState(false)
  const [cmImportRows, setCmImportRows] = useState<any[]>([])
  const [cmImportStatus, setCmImportStatus] = useState<string>('')
  const [cmImporting, setCmImporting] = useState(false)
  const cmImportFileRef = useRef<HTMLInputElement>(null)

  const [invoiceCurrency, setInvoiceCurrency] = useState<'CAD' | 'USD'>('CAD')
  const [usSearch, setUsSearch] = useState('')
  const [usFilterCustomer, setUsFilterCustomer] = useState('')
  const [usFilterStatus, setUsFilterStatus] = useState('')
  const [showUsImportModal, setShowUsImportModal] = useState(false)
  const [usImportRows, setUsImportRows] = useState<any[]>([])
  const [usImportStatus, setUsImportStatus] = useState<string>('')
  const [usImporting, setUsImporting] = useState(false)
  const usImportFileRef = useRef<HTMLInputElement>(null)

  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear())
  const [downloadingAllPDFs, setDownloadingAllPDFs] = useState(false)
  const [undoToast, setUndoToast] = useState<{ message: string; onUndo: () => void } | null>(null)
  const [invoiceError, setInvoiceError] = useState('')

  const [editInvoice, setEditInvoice] = useState<Invoice | null>(null)
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null)
  const [lineItems, setLineItems] = useState<InvoiceLineItem[]>([])
  const [form, setForm] = useState({
    customer_id: '',
    issued_at: getLocalDateString(),
    po_number: '',
    shipping: '0',
    tax_rate: '13',
    notes: '',
    wire_fee: '0',
    invoice_no: '',
  })

  useEffect(() => { fetchAll() }, [selectedYear])

  useEffect(() => {
    const channel = supabase
      .channel('invoices-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices' }, () => fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'credit_memos' }, () => fetchAll())
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (showDeliveryModal) { setShowDeliveryModal(false); return }
      if (showPaymentModal) { setShowPaymentModal(false); return }
      if (showAppliedModal) { setShowAppliedModal(false); setAppliedError(''); return }
      if (showCmModal) { setShowCmModal(false); setEditCm(null); setCmLineItems([]); setCmSelectedCustomer(null); setCmError(''); return }
      if (showUsImportModal) { setShowUsImportModal(false); return }
      if (showModal) { setShowModal(false); setEditInvoice(null); setLineItems([]); setSelectedCustomer(null); setInvoiceError('') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showModal, showCmModal, showDeliveryModal, showPaymentModal, showAppliedModal, showUsImportModal])

  async function fetchAll() {
    const [cad, usd, cust, rawMats, pack, cm] = await Promise.all([
      supabase.from('invoices').select('*, customers(company_name, warehouse_address, city, province, postal_code, payment_terms)').eq('currency', 'CAD').gte('issued_at', `${selectedYear}-01-01`).lte('issued_at', `${selectedYear}-12-31`).order('invoice_no', { ascending: false }),
      supabase.from('invoices').select('*, customers(company_name, warehouse_address, city, province, postal_code, payment_terms)').eq('currency', 'USD').gte('issued_at', `${selectedYear}-01-01`).lte('issued_at', `${selectedYear}-12-31`).order('invoice_no', { ascending: false }),
      supabase.from('customers').select('*').order('company_name'),
      supabase.from('raw_materials').select('id, item_no, name, unit, cost_per_unit_cad').order('item_no'),
      supabase.from('packaging').select('id, item_no, name, unit, avg_cost_cad, cost_cad').order('item_no'),
      supabase.from('credit_memos').select('*, customers(company_name, warehouse_address, city, province, postal_code, payment_terms)').gte('issued_at', `${selectedYear}-01-01`).lte('issued_at', `${selectedYear}-12-31`).order('memo_no', { ascending: false }),
    ])
    setCadInvoices(cad.data || [])
    setUsdInvoices(usd.data || [])
    setCustomers(cust.data || [])
    const allMaterials: MaterialItem[] = [
      ...(rawMats.data || []).map((r: any) => ({ id: r.id, item_no: r.item_no, name: r.name, unit: r.unit || '', cost: r.cost_per_unit_cad ?? 0, item_type: 'raw_material' as const })),
      ...(pack.data || []).map((p: any) => ({ id: p.id, item_no: p.item_no, name: p.name, unit: p.unit || '', cost: p.avg_cost_cad ?? p.cost_cad ?? 0, item_type: 'packaging' as const })),
    ].sort((a, b) => a.item_no.localeCompare(b.item_no))
    setMaterials(allMaterials)
    setCreditMemos(cm.data || [])
    setLoading(false)
  }

  async function handleCustomerChange(customerId: string) {
    const customer = customers.find(c => c.id === customerId) || null
    setSelectedCustomer(customer)
    setForm(prev => ({ ...prev, customer_id: customerId }))
    setLineItems(materials.map(m => ({
      item_id: m.id,
      item_type: m.item_type,
      item_no: m.item_no,
      name: m.name,
      unit: m.unit,
      base_unit: m.unit,
      weight_per_unit_kg: null,
      unit_price: m.cost,
      qty: 0,
      total: 0,
    })))
  }

  async function openEditModal(invoice: Invoice) {
    setInvoiceCurrency((invoice.currency as 'CAD' | 'USD') || 'CAD')
    setEditInvoice(invoice)
    const customer = customers.find(c => c.id === invoice.customer_id) || null
    setSelectedCustomer(customer)
    setForm({
      customer_id: invoice.customer_id,
      issued_at: invoice.issued_at,
      po_number: invoice.po_number || '',
      shipping: '0',
      tax_rate: String(Math.round(invoice.tax_rate * 100)),
      notes: invoice.notes || '',
      wire_fee: String(invoice.wire_fee || 0),
      invoice_no: invoice.invoice_no,
    })
    const { data: items } = await supabase.from('invoice_items').select('item_id, item_type, qty, unit_price_cad, unit, weight_per_unit_kg').eq('invoice_id', invoice.id)

    const existingMap: { [key: string]: { qty: number; unit_price: number; unit: string | null; weight_per_unit_kg: number | null } } = {}
    if (items) {
      items.forEach(item => {
        if (item.item_id) {
          existingMap[item.item_id] = { qty: item.qty, unit_price: item.unit_price_cad, unit: item.unit ?? null, weight_per_unit_kg: item.weight_per_unit_kg ?? null }
        }
      })
    }

    setLineItems(materials.map(m => ({
      item_id: m.id,
      item_type: m.item_type,
      item_no: m.item_no,
      name: m.name,
      unit: existingMap[m.id]?.unit ?? m.unit,
      base_unit: m.unit,
      weight_per_unit_kg: existingMap[m.id]?.weight_per_unit_kg ?? null,
      unit_price: existingMap[m.id]?.unit_price ?? m.cost,
      qty: existingMap[m.id]?.qty ?? 0,
      total: (existingMap[m.id]?.unit_price ?? m.cost) * (existingMap[m.id]?.qty ?? 0),
    })))
    setShowModal(true)
  }

  function updateQty(index: number, qty: number) {
    setLineItems(prev => {
      const updated = [...prev]
      updated[index] = { ...updated[index], qty, total: updated[index].unit_price * qty }
      return updated
    })
  }

  function updateUnitPrice(index: number, price: number) {
    setLineItems(prev => {
      const updated = [...prev]
      updated[index] = { ...updated[index], unit_price: price, total: price * updated[index].qty }
      return updated
    })
  }

  function updateUnit(index: number, unit: string) {
    setLineItems(prev => {
      const updated = [...prev]
      const needsWeight = CONTAINER_UNITS.includes(unit)
      updated[index] = { ...updated[index], unit, weight_per_unit_kg: needsWeight ? (updated[index].weight_per_unit_kg ?? 0) : null }
      return updated
    })
  }

  function updateWeightPerUnit(index: number, kg: number) {
    setLineItems(prev => {
      const updated = [...prev]
      updated[index] = { ...updated[index], weight_per_unit_kg: kg }
      return updated
    })
  }

  const activeItems = lineItems.filter(item => item.qty > 0)
  const subtotal = activeItems.reduce((sum, item) => sum + item.total, 0)
  const shipping = parseFloat(form.shipping) || 0
  const taxBase = subtotal + shipping
  const taxAmount = taxBase * (parseFloat(form.tax_rate) / 100)
  const total = taxBase + taxAmount
  const wireFee = parseFloat(form.wire_fee) || 0
  const receivedAmount = total - wireFee
  const totalBoxes = Math.ceil(activeItems.reduce((sum, item) => sum + item.qty, 0) / 36)

  async function openNewInvoiceModal(currency: 'CAD' | 'USD') {
    setInvoiceCurrency(currency)
    setEditInvoice(null)
    setLineItems([])
    setSelectedCustomer(null)
    const invoice_no = await generateInvoiceNo(currency)
    setForm({ customer_id: '', issued_at: getLocalDateString(), po_number: '', shipping: '0', tax_rate: currency === 'USD' ? '0' : '13', notes: '', wire_fee: '0', invoice_no })
    setInvoiceError('')
    setShowModal(true)
  }

  async function openNewCmModal() {
    setEditCm(null)
    setCmLineItems([])
    setCmSelectedCustomer(null)
    const memo_no = await generateMemoNo()
    setCmForm({ customer_id: '', issued_at: getLocalDateString(), po_number: '', tax_rate: '13', notes: '', applied_date: '', memo_no })
    setCmError('')
    setShowCmModal(true)
  }

  async function handleSubmit() {
    if (!form.customer_id || activeItems.length === 0) {
      alert('Please select a customer and add at least one item with quantity.')
      return
    }
    const notes = form.notes || ''

    const invoice_no = form.invoice_no.trim()
    if (!invoice_no) {
      setInvoiceError('Invoice number is required.')
      return
    }

    if (editInvoice) {
      // 수정 모드
      if (invoice_no !== editInvoice.invoice_no) {
        const { data: dup } = await supabase.from('invoices').select('id').eq('invoice_no', invoice_no).maybeSingle()
        if (dup) { setInvoiceError('Invoice number already exists.'); return }
      }
      await supabase.from('invoices').update({
        invoice_no,
        customer_id: form.customer_id,
        issued_at: form.issued_at,
        subtotal_cad: subtotal,
        tax_rate: parseFloat(form.tax_rate) / 100,
        tax_amount_cad: taxAmount,
        total_cad: total,
        notes,
        po_number: form.po_number || '',
        wire_fee: invoiceCurrency === 'USD' ? wireFee : null,
        received_amount: invoiceCurrency === 'USD' ? receivedAmount : null,
      }).eq('id', editInvoice.id)

      await supabase.from('invoice_items').delete().eq('invoice_id', editInvoice.id)
      await supabase.from('invoice_items').insert(
        activeItems.map(item => ({
          invoice_id: editInvoice.id,
          item_id: item.item_id,
          item_type: item.item_type,
          qty: item.qty,
          unit_price_cad: item.unit_price,
          line_total_cad: item.total,
          unit: item.unit,
          weight_per_unit_kg: item.weight_per_unit_kg ?? null,
        }))
      )
    } else {
      // 신규 생성
      const { data: dup } = await supabase.from('invoices').select('id').eq('invoice_no', invoice_no).maybeSingle()
      if (dup) { setInvoiceError('Invoice number already exists.'); return }

      const { data: invoice, error: insertError } = await supabase.from('invoices').insert([{
        customer_id: form.customer_id,
        issued_at: form.issued_at,
        status: 'draft',
        subtotal_cad: subtotal,
        tax_rate: parseFloat(form.tax_rate) / 100,
        tax_amount_cad: taxAmount,
        total_cad: total,
        currency: invoiceCurrency,
        notes,
        po_number: form.po_number || '',
        invoice_no,
        wire_fee: invoiceCurrency === 'USD' ? wireFee : null,
        received_amount: invoiceCurrency === 'USD' ? receivedAmount : null,
      }]).select().single()

      if (insertError) {
        console.error('invoice insert error:', insertError)
        setInvoiceError(insertError.message)
        return
      }

      if (invoice) {
        await supabase.from('invoice_items').insert(
          activeItems.map(item => ({
            invoice_id: invoice.id,
            item_id: item.item_id,
            item_type: item.item_type,
            qty: item.qty,
            unit_price_cad: item.unit_price,
            line_total_cad: item.total,
            unit: item.unit,
            weight_per_unit_kg: item.weight_per_unit_kg ?? null,
          }))
        )
      }
    }

    setInvoiceError('')
    setShowModal(false)
    setEditInvoice(null)
    setLineItems([])
    setSelectedCustomer(null)
    setForm({ customer_id: '', issued_at: getLocalDateString(), po_number: '', shipping: '0', tax_rate: '13', notes: '', wire_fee: '0', invoice_no: '' })
    fetchAll()
  }

  async function resolveItemInfo(items: { item_id: string; item_type: string }[]): Promise<Map<string, { item_no: string; name: string; unit: string }>> {
    const rawIds = items.filter(i => i.item_type === 'raw_material').map(i => i.item_id)
    const packIds = items.filter(i => i.item_type === 'packaging').map(i => i.item_id)
    const infoMap = new Map<string, { item_no: string; name: string; unit: string }>()
    const [rawRes, packRes] = await Promise.all([
      rawIds.length > 0 ? supabase.from('raw_materials').select('id, item_no, name, unit').in('id', rawIds) : { data: [] },
      packIds.length > 0 ? supabase.from('packaging').select('id, item_no, name, unit').in('id', packIds) : { data: [] },
    ])
    for (const r of rawRes.data || []) infoMap.set(r.id, { item_no: r.item_no, name: r.name, unit: r.unit || '' })
    for (const p of packRes.data || []) infoMap.set(p.id, { item_no: p.item_no, name: p.name, unit: p.unit || '' })
    return infoMap
  }

  function formatUnitSize(unit: string, weightPerUnitKg?: number | null): string {
    if (weightPerUnitKg && weightPerUnitKg > 0) return `${unit} (${weightPerUnitKg}kg/${unit})`
    return unit
  }

  async function handleDownloadPDF(invoice: Invoice) {
    const { data: items } = await supabase
      .from('invoice_items')
      .select('item_id, item_type, qty, unit_price_cad, line_total_cad, unit, weight_per_unit_kg')
      .eq('invoice_id', invoice.id)

    if (!items || !invoice.customers) return

    const infoMap = await resolveItemInfo(items)

    generateInvoicePDF({
      invoice_no: invoice.invoice_no,
      issued_at: invoice.issued_at,
      po_number: invoice.po_number || '',
      payment_terms: invoice.customers.payment_terms || '',
      currency: invoice.currency || 'CAD',
      wire_fee: invoice.wire_fee || 0,
      received_amount: invoice.received_amount ?? undefined,
      customer: {
        company_name: invoice.customers.company_name,
        warehouse_address: invoice.customers.warehouse_address,
        city: invoice.customers.city,
        province: invoice.customers.province,
        postal_code: invoice.customers.postal_code,
      },
      items: items.map(item => {
        const info = infoMap.get(item.item_id)
        return {
          sku: info?.item_no || '',
          name: info?.name || '',
          size: formatUnitSize(item.unit || info?.unit || '', item.weight_per_unit_kg),
          unit_price: item.unit_price_cad,
          qty: item.qty,
          total: item.line_total_cad,
        }
      }),
      subtotal: invoice.subtotal_cad,
      shipping: 0,
      tax_rate: invoice.tax_rate,
      tax_amount: invoice.tax_amount_cad,
      total: invoice.total_cad,
      notes: invoice.notes || '',
    })
  }

  async function handleDownloadAllPDFs() {
    setDownloadingAllPDFs(true)
    const { data: invoices } = await supabase
      .from('invoices')
      .select('*, customers(company_name, warehouse_address, city, province, postal_code, payment_terms)')
      .gte('issued_at', `${selectedYear}-01-01`)
      .lte('issued_at', `${selectedYear}-12-31`)
      .order('invoice_no', { ascending: true })

    if (!invoices || invoices.length === 0) { setDownloadingAllPDFs(false); return }

    const zip = new JSZip()
    for (const invoice of invoices) {
      if (!invoice.customers) continue
      const { data: items } = await supabase
        .from('invoice_items')
        .select('item_id, item_type, qty, unit_price_cad, line_total_cad, unit, weight_per_unit_kg')
        .eq('invoice_id', invoice.id)
      if (!items) continue
      const infoMap = await resolveItemInfo(items)
      const blob = generateInvoicePDF({
        invoice_no: invoice.invoice_no,
        issued_at: invoice.issued_at,
        po_number: invoice.po_number || '',
        payment_terms: invoice.customers.payment_terms || '',
        currency: invoice.currency || 'CAD',
        wire_fee: invoice.wire_fee || 0,
        received_amount: invoice.received_amount ?? undefined,
        customer: {
          company_name: invoice.customers.company_name,
          warehouse_address: invoice.customers.warehouse_address,
          city: invoice.customers.city,
          province: invoice.customers.province,
          postal_code: invoice.customers.postal_code,
        },
        items: items.map(item => {
          const info = infoMap.get(item.item_id)
          return {
            sku: info?.item_no || '',
            name: info?.name || '',
            size: formatUnitSize(item.unit || info?.unit || '', item.weight_per_unit_kg),
            unit_price: item.unit_price_cad,
            qty: item.qty,
            total: item.line_total_cad,
          }
        }),
        subtotal: invoice.subtotal_cad,
        shipping: 0,
        tax_rate: invoice.tax_rate,
        tax_amount: invoice.tax_amount_cad,
        total: invoice.total_cad,
        notes: invoice.notes || '',
      }, true) as Blob
      zip.file(`${invoice.invoice_no}.pdf`, blob)
    }

    const zipBlob = await zip.generateAsync({ type: 'blob' })
    const url = URL.createObjectURL(zipBlob)
    const a = document.createElement('a')
    a.href = url
    a.download = `iampure_invoices_${selectedYear}.zip`
    a.click()
    URL.revokeObjectURL(url)
    setDownloadingAllPDFs(false)
  }

  async function handleDelete(invoiceId: string) {
    if (!confirm('Delete this invoice?')) return
    const inv = cadInvoices.find(i => i.id === invoiceId) || usdInvoices.find(i => i.id === invoiceId)
    if (!inv) return
    const old = { ...inv }
    await logActivity(supabase, 'invoices', invoiceId, 'DELETE', old)
    await supabase.from('invoice_items').delete().eq('invoice_id', invoiceId)
    await supabase.from('invoices').delete().eq('id', invoiceId)
    fetchAll()
    setUndoToast({
      message: `Invoice "${old.invoice_no}" deleted.`,
      onUndo: async () => {
        const { customers: _c, ...invoiceRow } = old
        await supabase.from('invoices').upsert([invoiceRow])
        await logActivity(supabase, 'invoices', invoiceId, 'UPDATE', null, old)
        setUndoToast(null)
        fetchAll()
      },
    })
  }

  function downloadTemplate() {
    const rows = [
      {
        'Invoice #': 'INV-2025-001',
        'Customer Name': 'Example Retailer Inc.',
        'Date': '2025-01-15',
        'PO #': 'PO12345',
        'Status': 'paid',
        'Delivery Date': '2025-01-20',
        'Payment Date': '2025-02-15',
        'Notes': '',
        'SKU': 'IPB-001',
        'Qty': 12,
        'Unit Price CAD': 25.00,
        'Tax Rate %': 13,
      },
      {
        'Invoice #': 'INV-2025-001',
        'Customer Name': 'Example Retailer Inc.',
        'Date': '2025-01-15',
        'PO #': 'PO12345',
        'Status': 'paid',
        'Delivery Date': '2025-01-20',
        'Payment Date': '2025-02-15',
        'Notes': '',
        'SKU': 'IPB-002',
        'Qty': 6,
        'Unit Price CAD': 30.00,
        'Tax Rate %': 13,
      },
    ]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Import Template')
    XLSX.writeFile(wb, 'invoice_import_template.xlsx')
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const data = ev.target?.result
      const wb = XLSX.read(data, { type: 'binary', cellDates: true })
      const ws = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json(ws, { raw: false })
      setImportRows(rows as any[])
      setImportStatus('')
    }
    reader.readAsBinaryString(file)
  }

  async function handleImport() {
    if (importRows.length === 0) return
    setImporting(true)
    setImportStatus('')

    const grouped: { [key: string]: any[] } = {}
    for (const row of importRows) {
      const no = String(row['Invoice #'] || '').trim()
      if (!no) continue
      if (!grouped[no]) grouped[no] = []
      grouped[no].push(row)
    }

    const { data: allCustomers } = await supabase.from('customers').select('id, company_name')
    const { data: allRawMats } = await supabase.from('raw_materials').select('id, item_no, cost_per_unit_cad, cost_cad')
    const { data: allPack } = await supabase.from('packaging').select('id, item_no, avg_cost_cad, cost_cad')
    const { data: existingInvoices } = await supabase.from('invoices').select('invoice_no')
    const existingNos = new Set((existingInvoices || []).map(i => i.invoice_no))

    const customerMap: { [name: string]: string } = {}
    for (const c of allCustomers || []) customerMap[c.company_name.toLowerCase()] = c.id

    const itemMap: { [itemNo: string]: { id: string; item_type: 'raw_material' | 'packaging'; cost: number } } = {}
    for (const r of allRawMats || []) itemMap[r.item_no.toUpperCase()] = { id: r.id, item_type: 'raw_material', cost: r.cost_per_unit_cad ?? r.cost_cad ?? 0 }
    for (const p of allPack || []) itemMap[p.item_no.toUpperCase()] = { id: p.id, item_type: 'packaging', cost: p.avg_cost_cad ?? p.cost_cad ?? 0 }

    let imported = 0, skipped = 0
    const errors: string[] = []

    for (const [invoiceNo, rows] of Object.entries(grouped)) {
      if (existingNos.has(invoiceNo)) {
        skipped++
        errors.push(`${invoiceNo}: already exists, skipped`)
        continue
      }

      const first = rows[0]
      const customerName = String(first['Customer Name'] || '').trim()
      const customerId = customerMap[customerName.toLowerCase()]
      if (!customerId) {
        skipped++
        errors.push(`${invoiceNo}: customer "${customerName}" not found`)
        continue
      }

      const issuedAt = String(first['Date'] || '').trim()
      const taxRate = parseFloat(String(first['Tax Rate %'] || '13')) / 100
      const poNumber = String(first['PO #'] || '').trim()
      const status = String(first['Status'] || 'paid').trim()
      const deliveryDate = String(first['Delivery Date'] || '').trim() || null
      const paymentDate = String(first['Payment Date'] || '').trim() || null
      const notes = String(first['Notes'] || '').trim()

      const lineItems: { item_id: string; item_type: string; qty: number; unit_price_cad: number; line_total_cad: number }[] = []
      let hasError = false

      for (const row of rows) {
        const sku = String(row['SKU'] || '').trim().toUpperCase()
        const qty = parseInt(String(row['Qty'] || '0'))
        const unitPrice = parseFloat(String(row['Unit Price CAD'] || '0'))
        if (!sku || qty <= 0) continue
        const item = itemMap[sku]
        if (!item) {
          errors.push(`${invoiceNo}: Item # "${sku}" not found`)
          hasError = true
          break
        }
        lineItems.push({ item_id: item.id, item_type: item.item_type, qty, unit_price_cad: unitPrice, line_total_cad: unitPrice * qty })
      }

      if (hasError || lineItems.length === 0) {
        skipped++
        continue
      }

      const subtotal = lineItems.reduce((s, i) => s + i.line_total_cad, 0)
      const taxAmount = subtotal * taxRate
      const total = subtotal + taxAmount

      const { data: inv, error } = await supabase.from('invoices').insert([{
        invoice_no: invoiceNo,
        customer_id: customerId,
        issued_at: issuedAt,
        status,
        subtotal_cad: subtotal,
        tax_rate: taxRate,
        tax_amount_cad: taxAmount,
        total_cad: total,
        currency: 'CAD',
        notes,
        po_number: poNumber,
        delivery_date: deliveryDate,
        payment_date: paymentDate,
      }]).select().single()

      if (error || !inv) {
        skipped++
        errors.push(`${invoiceNo}: DB error - ${error?.message}`)
        continue
      }

      await supabase.from('invoice_items').insert(lineItems.map(i => ({ ...i, invoice_id: inv.id })))
      imported++
    }

    setImportStatus(`Done: ${imported} imported, ${skipped} skipped.\n${errors.join('\n')}`)
    setImporting(false)
    if (imported > 0) fetchAll()
  }

  function downloadUsTemplate() {
    const rows = [
      {
        'Invoice #': 'USINV-2025-001',
        'Customer Name': 'Example US Retailer Inc.',
        'Date': '2025-01-15',
        'PO #': 'PO12345',
        'Status': 'paid',
        'Delivery Date': '2025-01-20',
        'Payment Date': '2025-02-15',
        'Notes': '',
        'SKU': 'IPB-001',
        'Qty': 12,
        'Unit Price USD': 25.00,
        'Tax Rate %': 0,
      },
      {
        'Invoice #': 'USINV-2025-001',
        'Customer Name': 'Example US Retailer Inc.',
        'Date': '2025-01-15',
        'PO #': 'PO12345',
        'Status': 'paid',
        'Delivery Date': '2025-01-20',
        'Payment Date': '2025-02-15',
        'Notes': '',
        'SKU': 'IPB-002',
        'Qty': 6,
        'Unit Price USD': 30.00,
        'Tax Rate %': 0,
      },
    ]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Import Template')
    XLSX.writeFile(wb, 'invoice_us_import_template.xlsx')
  }

  function handleUsFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const data = ev.target?.result
      const wb = XLSX.read(data, { type: 'binary', cellDates: true })
      const ws = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json(ws, { raw: false })
      setUsImportRows(rows as any[])
      setUsImportStatus('')
    }
    reader.readAsBinaryString(file)
  }

  async function handleUsImport() {
    if (usImportRows.length === 0) return
    setUsImporting(true)
    setUsImportStatus('')

    const grouped: { [key: string]: any[] } = {}
    for (const row of usImportRows) {
      const no = String(row['Invoice #'] || '').trim()
      if (!no) continue
      if (!grouped[no]) grouped[no] = []
      grouped[no].push(row)
    }

    const { data: allCustomers } = await supabase.from('customers').select('id, company_name')
    const { data: allRawMatsUs } = await supabase.from('raw_materials').select('id, item_no, cost_per_unit_cad, cost_cad')
    const { data: allPackUs } = await supabase.from('packaging').select('id, item_no, avg_cost_cad, cost_cad')
    const { data: existingInvoices } = await supabase.from('invoices').select('invoice_no')
    const existingNos = new Set((existingInvoices || []).map(i => i.invoice_no))

    const customerMap: { [name: string]: string } = {}
    for (const c of allCustomers || []) customerMap[c.company_name.toLowerCase()] = c.id

    const itemMapUs: { [itemNo: string]: { id: string; item_type: 'raw_material' | 'packaging'; cost: number } } = {}
    for (const r of allRawMatsUs || []) itemMapUs[r.item_no.toUpperCase()] = { id: r.id, item_type: 'raw_material', cost: r.cost_per_unit_cad ?? r.cost_cad ?? 0 }
    for (const p of allPackUs || []) itemMapUs[p.item_no.toUpperCase()] = { id: p.id, item_type: 'packaging', cost: p.avg_cost_cad ?? p.cost_cad ?? 0 }

    let imported = 0, skipped = 0
    const errors: string[] = []

    for (const [invoiceNo, rows] of Object.entries(grouped)) {
      if (existingNos.has(invoiceNo)) {
        skipped++
        errors.push(`${invoiceNo}: already exists, skipped`)
        continue
      }

      const first = rows[0]
      const customerName = String(first['Customer Name'] || '').trim()
      const customerId = customerMap[customerName.toLowerCase()]
      if (!customerId) {
        skipped++
        errors.push(`${invoiceNo}: customer "${customerName}" not found`)
        continue
      }

      const issuedAt = String(first['Date'] || '').trim()
      const taxRate = parseFloat(String(first['Tax Rate %'] || '0')) / 100
      const poNumber = String(first['PO #'] || '').trim()
      const status = String(first['Status'] || 'paid').trim()
      const deliveryDate = String(first['Delivery Date'] || '').trim() || null
      const paymentDate = String(first['Payment Date'] || '').trim() || null
      const notes = String(first['Notes'] || '').trim()

      const lineItems: { item_id: string; item_type: 'raw_material' | 'packaging'; qty: number; unit_price_cad: number; line_total_cad: number }[] = []
      let hasError = false

      for (const row of rows) {
        const sku = String(row['SKU'] || '').trim().toUpperCase()
        const qty = parseInt(String(row['Qty'] || '0'))
        const unitPrice = parseFloat(String(row['Unit Price USD'] || '0'))
        if (!sku || qty <= 0) continue
        const item = itemMapUs[sku]
        if (!item) {
          errors.push(`${invoiceNo}: SKU "${sku}" not found`)
          hasError = true
          break
        }
        lineItems.push({ item_id: item.id, item_type: item.item_type, qty, unit_price_cad: unitPrice, line_total_cad: unitPrice * qty })
      }

      if (hasError || lineItems.length === 0) {
        skipped++
        continue
      }

      const subtotal = lineItems.reduce((s, i) => s + i.line_total_cad, 0)
      const taxAmount = subtotal * taxRate
      const total = subtotal + taxAmount

      const { data: inv, error } = await supabase.from('invoices').insert([{
        invoice_no: invoiceNo,
        customer_id: customerId,
        issued_at: issuedAt,
        status,
        subtotal_cad: subtotal,
        tax_rate: taxRate,
        tax_amount_cad: taxAmount,
        total_cad: total,
        currency: 'USD',
        notes,
        po_number: poNumber,
        delivery_date: deliveryDate,
        payment_date: paymentDate,
      }]).select().single()

      if (error || !inv) {
        skipped++
        errors.push(`${invoiceNo}: DB error - ${error?.message}`)
        continue
      }

      await supabase.from('invoice_items').insert(lineItems.map(i => ({ ...i, invoice_id: inv.id })))
      imported++
    }

    setUsImportStatus(`Done: ${imported} imported, ${skipped} skipped.\n${errors.join('\n')}`)
    setUsImporting(false)
    if (imported > 0) fetchAll()
  }

  // ── Credit Memo helpers ──

  async function cmHandleCustomerChange(customerId: string) {
    const customer = customers.find(c => c.id === customerId) || null
    setCmSelectedCustomer(customer)
    setCmForm(prev => ({ ...prev, customer_id: customerId }))
    setCmLineItems(materials.map(m => ({
      item_id: m.id, item_type: m.item_type, item_no: m.item_no, name: m.name,
      unit: m.unit, unit_price: m.cost, qty: 0, total: 0,
    })))
  }

  async function openEditCm(cm: CreditMemo) {
    setEditCm(cm)
    setCmSelectedCustomer(customers.find(c => c.id === cm.customer_id) || null)
    setCmForm({ customer_id: cm.customer_id, issued_at: cm.issued_at, po_number: cm.po_number || '', tax_rate: String(Math.round(cm.tax_rate * 100)), notes: cm.notes || '', applied_date: cm.applied_date || '', memo_no: cm.memo_no })
    const { data: items } = await supabase.from('credit_memo_items').select('item_id, item_type, qty, unit_price_cad').eq('memo_id', cm.id)
    const existingMap: { [key: string]: { qty: number; unit_price: number } } = {}
    if (items) items.forEach(item => { if (item.item_id) existingMap[item.item_id] = { qty: item.qty, unit_price: item.unit_price_cad } })
    setCmLineItems(materials.map(m => ({
      item_id: m.id, item_type: m.item_type, item_no: m.item_no, name: m.name, unit: m.unit,
      unit_price: existingMap[m.id]?.unit_price ?? m.cost,
      qty: existingMap[m.id]?.qty ?? 0,
      total: (existingMap[m.id]?.unit_price ?? m.cost) * (existingMap[m.id]?.qty ?? 0),
    })))
    setShowCmModal(true)
  }

  function cmUpdateQty(index: number, qty: number) {
    setCmLineItems(prev => { const u = [...prev]; u[index] = { ...u[index], qty, total: u[index].unit_price * qty }; return u })
  }
  function cmUpdateUnitPrice(index: number, price: number) {
    setCmLineItems(prev => { const u = [...prev]; u[index] = { ...u[index], unit_price: price, total: price * u[index].qty }; return u })
  }

  const cmActiveItems = cmLineItems.filter(i => i.qty > 0)
  const cmSubtotal = cmActiveItems.reduce((s, i) => s + i.total, 0)
  const cmTaxAmount = cmSubtotal * (parseFloat(cmForm.tax_rate) / 100)
  const cmTotal = cmSubtotal + cmTaxAmount

  async function generateInvoiceNo(currency: 'CAD' | 'USD'): Promise<string> {
    const yr = new Date().getFullYear().toString().slice(2)
    // Invoice numbers carry the ESHCO Elements "EE" prefix: CAD → EE26-00001, USD → EE26-U0001
    const prefix = currency === 'USD' ? `EE${yr}-U` : `EE${yr}-`
    const pad = currency === 'USD' ? 4 : 5
    const { data } = await supabase
      .from('invoices')
      .select('invoice_no')
      .eq('currency', currency)
      .like('invoice_no', `${prefix}%`)
      .is('deleted_at', null)
      .order('invoice_no', { ascending: true })
    const used = new Set(
      (data || []).map(inv => parseInt(inv.invoice_no.slice(prefix.length))).filter(n => !isNaN(n))
    )
    let next = 1
    while (used.has(next)) next++
    return `${prefix}${String(next).padStart(pad, '0')}`
  }

  async function generateMemoNo(): Promise<string> {
    const yr = new Date().getFullYear().toString().slice(2)
    const { data } = await supabase
      .from('credit_memos')
      .select('memo_no')
      .like('memo_no', `C${yr}-%`)
      .order('memo_no', { ascending: true })
    const used = new Set(
      (data || []).map(m => parseInt(m.memo_no.replace(`C${yr}-`, ''))).filter(n => !isNaN(n))
    )
    let next = 1
    while (used.has(next)) next++
    return `C${yr}-${String(next).padStart(5, '0')}`
  }

  const [cmSubmitting, setCmSubmitting] = useState(false)
  const [cmError, setCmError] = useState('')

  async function handleCmSubmit() {
    if (!cmForm.customer_id || cmActiveItems.length === 0) {
      alert('Please select a customer and add at least one item.')
      return
    }
    setCmSubmitting(true)
    setCmError('')
    try {
      const memo_no = cmForm.memo_no.trim()
      if (!memo_no) { setCmError('Credit memo number is required.'); setCmSubmitting(false); return }

      if (editCm) {
        if (memo_no !== editCm.memo_no) {
          const { data: dup } = await supabase.from('credit_memos').select('id').eq('memo_no', memo_no).maybeSingle()
          if (dup) { setCmError('Credit memo number already exists.'); setCmSubmitting(false); return }
        }
        const { error: updErr } = await supabase.from('credit_memos').update({
          memo_no,
          customer_id: cmForm.customer_id, issued_at: cmForm.issued_at,
          subtotal_cad: cmSubtotal, tax_rate: parseFloat(cmForm.tax_rate) / 100,
          tax_amount_cad: cmTaxAmount, total_cad: cmTotal,
          notes: cmForm.notes, po_number: cmForm.po_number || '',
          applied_date: cmForm.applied_date || null,
        }).eq('id', editCm.id)
        if (updErr) throw updErr
        await supabase.from('credit_memo_items').delete().eq('memo_id', editCm.id)
        const { error: itemErr } = await supabase.from('credit_memo_items').insert(cmActiveItems.map(i => ({ memo_id: editCm.id, item_id: i.item_id, item_type: i.item_type, qty: i.qty, unit_price_cad: i.unit_price, line_total_cad: i.total })))
        if (itemErr) throw itemErr
      } else {
        const { data: dup } = await supabase.from('credit_memos').select('id').eq('memo_no', memo_no).maybeSingle()
        if (dup) { setCmError('Credit memo number already exists.'); setCmSubmitting(false); return }
        const { data: cm, error: insErr } = await supabase.from('credit_memos').insert([{
          memo_no, customer_id: cmForm.customer_id, issued_at: cmForm.issued_at, status: 'draft',
          subtotal_cad: cmSubtotal, tax_rate: parseFloat(cmForm.tax_rate) / 100,
          tax_amount_cad: cmTaxAmount, total_cad: cmTotal, currency: 'CAD',
          notes: cmForm.notes, po_number: cmForm.po_number || '',
          applied_date: cmForm.applied_date || null,
        }]).select().single()
        if (insErr) throw insErr
        if (cm) {
          const { error: itemErr } = await supabase.from('credit_memo_items').insert(cmActiveItems.map(i => ({ memo_id: cm.id, item_id: i.item_id, item_type: i.item_type, qty: i.qty, unit_price_cad: i.unit_price, line_total_cad: i.total })))
          if (itemErr) throw itemErr
        }
      }
      setShowCmModal(false); setEditCm(null); setCmLineItems([]); setCmSelectedCustomer(null)
      setCmForm({ customer_id: '', issued_at: getLocalDateString(), po_number: '', tax_rate: '13', notes: '', applied_date: '', memo_no: '' })
      fetchAll()
    } catch (err: any) {
      setCmError(err?.message || 'An error occurred. Please try again.')
    } finally {
      setCmSubmitting(false)
    }
  }

  async function handleCmDownloadPDF(cm: CreditMemo) {
    const { data: items } = await supabase.from('credit_memo_items').select('item_id, item_type, qty, unit_price_cad, line_total_cad').eq('memo_id', cm.id)
    if (!items || !cm.customers) return
    const infoMap = await resolveItemInfo(items.filter(i => i.item_id && i.item_type))
    generateCreditMemoPDF({
      memo_no: cm.memo_no, issued_at: cm.issued_at, applied_date: cm.applied_date || undefined, po_number: cm.po_number || '',
      payment_terms: cm.customers.payment_terms || '',
      customer: { company_name: cm.customers.company_name, warehouse_address: cm.customers.warehouse_address, city: cm.customers.city, province: cm.customers.province, postal_code: cm.customers.postal_code },
      items: items.map(i => {
        const info = infoMap.get(i.item_id)
        return { sku: info?.item_no || '', name: info?.name || '', size: info?.unit || '', unit_price: i.unit_price_cad, qty: i.qty, total: i.line_total_cad }
      }),
      subtotal: cm.subtotal_cad, tax_rate: cm.tax_rate, tax_amount: cm.tax_amount_cad, total: cm.total_cad, notes: cm.notes || '',
    })
  }

  function downloadCmTemplate() {
    const rows = [
      {
        'Credit Memo #': 'C25-00001',
        'Customer Name': 'Example Retailer Inc.',
        'Date': '2025-01-15',
        'Reference #': 'REF001',
        'Status': 'applied',
        'Applied Date': '2025-02-01',
        'Notes': '',
        'SKU': 'IPB-001',
        'Qty': 12,
        'Unit Price CAD': 25.00,
        'Tax Rate %': 13,
      },
      {
        'Credit Memo #': 'C25-00001',
        'Customer Name': 'Example Retailer Inc.',
        'Date': '2025-01-15',
        'Reference #': 'REF001',
        'Status': 'applied',
        'Applied Date': '2025-02-01',
        'Notes': '',
        'SKU': 'IPB-002',
        'Qty': 6,
        'Unit Price CAD': 30.00,
        'Tax Rate %': 13,
      },
    ]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Import Template')
    XLSX.writeFile(wb, 'credit_memo_import_template.xlsx')
  }

  function handleCmFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const data = ev.target?.result
      const wb = XLSX.read(data, { type: 'binary', cellDates: true })
      const ws = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json(ws, { raw: false })
      setCmImportRows(rows as any[])
      setCmImportStatus('')
    }
    reader.readAsBinaryString(file)
  }

  async function handleCmImport() {
    if (cmImportRows.length === 0) return
    setCmImporting(true)
    setCmImportStatus('')

    const grouped: { [key: string]: any[] } = {}
    for (const row of cmImportRows) {
      const no = String(row['Credit Memo #'] || '').trim()
      if (!no) continue
      if (!grouped[no]) grouped[no] = []
      grouped[no].push(row)
    }

    const { data: allCustomersCm } = await supabase.from('customers').select('id, company_name')
    const { data: allRawMatsCm } = await supabase.from('raw_materials').select('id, item_no, cost_per_unit_cad, cost_cad')
    const { data: allPackCm } = await supabase.from('packaging').select('id, item_no, avg_cost_cad, cost_cad')
    const { data: existingMemos } = await supabase.from('credit_memos').select('memo_no')
    const existingNos = new Set((existingMemos || []).map(m => m.memo_no))

    const customerMap: { [name: string]: string } = {}
    for (const c of allCustomersCm || []) customerMap[c.company_name.toLowerCase()] = c.id

    const itemMapCm: { [itemNo: string]: { id: string; item_type: 'raw_material' | 'packaging'; cost: number } } = {}
    for (const r of allRawMatsCm || []) itemMapCm[r.item_no.toUpperCase()] = { id: r.id, item_type: 'raw_material', cost: r.cost_per_unit_cad ?? r.cost_cad ?? 0 }
    for (const p of allPackCm || []) itemMapCm[p.item_no.toUpperCase()] = { id: p.id, item_type: 'packaging', cost: p.avg_cost_cad ?? p.cost_cad ?? 0 }

    let imported = 0, skipped = 0
    const errors: string[] = []

    for (const [memoNo, rows] of Object.entries(grouped)) {
      if (existingNos.has(memoNo)) {
        skipped++
        errors.push(`${memoNo}: already exists, skipped`)
        continue
      }

      const first = rows[0]
      const customerName = String(first['Customer Name'] || '').trim()
      const customerId = customerMap[customerName.toLowerCase()]
      if (!customerId) {
        skipped++
        errors.push(`${memoNo}: customer "${customerName}" not found`)
        continue
      }

      const issuedAt = String(first['Date'] || '').trim()
      const taxRate = parseFloat(String(first['Tax Rate %'] || '13')) / 100
      const poNumber = String(first['Reference #'] || '').trim()
      const status = String(first['Status'] || 'draft').trim()
      const appliedDate = String(first['Applied Date'] || '').trim() || null
      const notes = String(first['Notes'] || '').trim()

      const lineItemsToInsert: { item_id: string; item_type: 'raw_material' | 'packaging'; qty: number; unit_price_cad: number; line_total_cad: number }[] = []
      let hasError = false

      for (const row of rows) {
        const sku = String(row['SKU'] || '').trim().toUpperCase()
        const qty = parseInt(String(row['Qty'] || '0'))
        const unitPrice = parseFloat(String(row['Unit Price CAD'] || '0'))
        if (!sku || qty <= 0) continue
        const item = itemMapCm[sku]
        if (!item) {
          errors.push(`${memoNo}: SKU "${sku}" not found`)
          hasError = true
          break
        }
        lineItemsToInsert.push({ item_id: item.id, item_type: item.item_type, qty, unit_price_cad: unitPrice, line_total_cad: unitPrice * qty })
      }

      if (hasError || lineItemsToInsert.length === 0) {
        skipped++
        continue
      }

      const subtotal = lineItemsToInsert.reduce((s, i) => s + i.line_total_cad, 0)
      const taxAmount = subtotal * taxRate
      const total = subtotal + taxAmount

      const { data: cm, error } = await supabase.from('credit_memos').insert([{
        memo_no: memoNo,
        customer_id: customerId,
        issued_at: issuedAt,
        status,
        subtotal_cad: subtotal,
        tax_rate: taxRate,
        tax_amount_cad: taxAmount,
        total_cad: total,
        currency: 'CAD',
        notes,
        po_number: poNumber,
        applied_date: appliedDate,
      }]).select().single()

      if (error || !cm) {
        skipped++
        errors.push(`${memoNo}: DB error - ${error?.message}`)
        continue
      }

      await supabase.from('credit_memo_items').insert(lineItemsToInsert.map(i => ({ ...i, memo_id: cm.id })))
      imported++
    }

    setCmImportStatus(`Done: ${imported} imported, ${skipped} skipped.\n${errors.join('\n')}`)
    setCmImporting(false)
    if (imported > 0) fetchAll()
  }

  async function handleCmDelete(id: string) {
    if (!confirm('Delete this credit memo?')) return
    const cm = creditMemos.find(m => m.id === id)
    if (!cm) return
    const old = { ...cm }
    await logActivity(supabase, 'credit_memos', id, 'DELETE', old)
    await supabase.from('credit_memos').delete().eq('id', id)
    fetchAll()
    setUndoToast({
      message: `Credit memo "${old.memo_no}" deleted.`,
      onUndo: async () => {
        const { customers: _c, ...memoRow } = old
        await supabase.from('credit_memos').upsert([memoRow])
        await logActivity(supabase, 'credit_memos', id, 'UPDATE', null, old)
        setUndoToast(null)
        fetchAll()
      },
    })
  }

  async function updateCmStatus(id: string, status: string) {
    if (status === 'applied') {
      setAppliedInfo({ memoId: id, date: getLocalDateString() })
      setShowAppliedModal(true)
    } else {
      await supabase.from('credit_memos').update({ status, applied_date: null }).eq('id', id)
      fetchAll()
    }
  }

  const [appliedError, setAppliedError] = useState('')

  async function confirmApplied() {
    setAppliedError('')
    const { error: e1 } = await supabase.from('credit_memos').update({ status: 'applied' }).eq('id', appliedInfo.memoId)
    if (e1) { setAppliedError(e1.message); return }
    const { error: e2 } = await supabase.from('credit_memos').update({ applied_date: appliedInfo.date }).eq('id', appliedInfo.memoId)
    if (e2) { setAppliedError('applied_date column missing — run: ALTER TABLE credit_memos ADD COLUMN applied_date date;'); return }
    setShowAppliedModal(false)
    fetchAll()
  }

  const filteredCm = creditMemos.filter(cm => {
    const matchSearch = !cmSearch ||
      cm.memo_no?.toLowerCase().includes(cmSearch.toLowerCase()) ||
      cm.customers?.company_name?.toLowerCase().includes(cmSearch.toLowerCase())
    const matchCustomer = !cmFilterCustomer || cm.customer_id === cmFilterCustomer
    const matchStatus = !cmFilterStatus || cm.status === cmFilterStatus
    return matchSearch && matchCustomer && matchStatus
  })
  const filteredCmSubtotal = filteredCm.reduce((s, cm) => s + (cm.subtotal_cad || 0), 0)
  const filteredCmHST = filteredCm.reduce((s, cm) => s + (cm.tax_amount_cad || 0), 0)
  const filteredCmTotal = filteredCm.reduce((s, cm) => s + (cm.total_cad || 0), 0)

  const filteredUs = usdInvoices.filter(inv => {
    const matchSearch = !usSearch ||
      inv.invoice_no?.toLowerCase().includes(usSearch.toLowerCase()) ||
      inv.customers?.company_name?.toLowerCase().includes(usSearch.toLowerCase())
    const matchCustomer = !usFilterCustomer || inv.customer_id === usFilterCustomer
    const matchStatus = !usFilterStatus || inv.status === usFilterStatus
    return matchSearch && matchCustomer && matchStatus
  })
  const filteredUsSubtotal = filteredUs.reduce((s, inv) => s + (inv.subtotal_cad || 0), 0)
  const filteredUsHST = filteredUs.reduce((s, inv) => s + (inv.tax_amount_cad || 0), 0)
  const filteredUsTotal = filteredUs.reduce((s, inv) => s + (inv.total_cad || 0), 0)
  const filteredUsWireFee = filteredUs.reduce((s, inv) => s + (inv.wire_fee || 0), 0)
  const filteredUsReceived = filteredUs.reduce((s, inv) => s + (inv.received_amount || 0), 0)

  const cmStatusColor: { [key: string]: { bg: string; color: string } } = {
    draft:   { bg: '#f8fafc', color: '#64748b' },
    issued:  { bg: '#eff6ff', color: '#2563eb' },
    applied: { bg: '#f5f3ff', color: '#7c3aed' },
    void:    { bg: '#fef2f2', color: '#dc2626' },
  }

  async function updateStatus(invoiceId: string, status: string) {
    if (status === 'paid') {
      setPaymentInfo({ invoiceId, date: getLocalDateString() })
      setShowPaymentModal(true)
    } else {
      await supabase.from('invoices').update({ status, payment_date: null }).eq('id', invoiceId)
      fetchAll()
    }
  }

  async function confirmPayment() {
    await supabase.from('invoices').update({ status: 'paid', payment_date: paymentInfo.date }).eq('id', paymentInfo.invoiceId)
    setShowPaymentModal(false)
    fetchAll()
  }

  async function confirmDelivery() {
    await supabase.from('invoices').update({ delivery_date: deliveryInfo.date }).eq('id', deliveryInfo.invoiceId)
    setShowDeliveryModal(false)
    fetchAll()
  }

  const filtered = cadInvoices.filter(inv => {
    const matchSearch = !search ||
      inv.invoice_no?.toLowerCase().includes(search.toLowerCase()) ||
      inv.customers?.company_name?.toLowerCase().includes(search.toLowerCase())
    const matchCustomer = !filterCustomer || inv.customer_id === filterCustomer
    const matchStatus = !filterStatus || inv.status === filterStatus
    return matchSearch && matchCustomer && matchStatus
  })
  const filteredSubtotal = filtered.reduce((s, inv) => s + (inv.subtotal_cad || 0), 0)
  const filteredHST = filtered.reduce((s, inv) => s + (inv.tax_amount_cad || 0), 0)
  const filteredTotal = filtered.reduce((s, inv) => s + (inv.total_cad || 0), 0)

  const unpaidCadInvoices = cadInvoices.filter(inv => inv.status === 'sent')
  const unpaidUsdInvoices = usdInvoices.filter(inv => inv.status === 'sent')
  const unpaidCount = unpaidCadInvoices.length + unpaidUsdInvoices.length
  const unpaidTotal =
    unpaidCadInvoices.reduce((s, inv) => s + (inv.total_cad || 0), 0) +
    unpaidUsdInvoices.reduce((s, inv) => s + (inv.total_cad || 0), 0)

  const statusColor: { [key: string]: { bg: string; color: string } } = {
    draft: { bg: '#f8fafc', color: '#64748b' },
    sent: { bg: '#eff6ff', color: '#2563eb' },
    paid: { bg: '#f0fdf4', color: '#16a34a' },
  }

  async function handleExport() {
    const [cadRes, usdRes, cmRes] = await Promise.all([
      supabase.from('invoices').select('invoice_no, customers(company_name), issued_at, delivery_date, payment_date, subtotal_cad, tax_amount_cad, total_cad, status, po_number, notes')
        .eq('currency', 'CAD').gte('issued_at', `${selectedYear}-01-01`).lte('issued_at', `${selectedYear}-12-31`).order('invoice_no', { ascending: true }),
      supabase.from('invoices').select('invoice_no, customers(company_name), issued_at, delivery_date, payment_date, subtotal_cad, tax_amount_cad, total_cad, status, po_number, notes')
        .eq('currency', 'USD').gte('issued_at', `${selectedYear}-01-01`).lte('issued_at', `${selectedYear}-12-31`).order('invoice_no', { ascending: true }),
      supabase.from('credit_memos').select('memo_no, customers(company_name), issued_at, applied_date, subtotal_cad, tax_amount_cad, total_cad, status, notes')
        .gte('issued_at', `${selectedYear}-01-01`).lte('issued_at', `${selectedYear}-12-31`).order('memo_no', { ascending: true }),
    ])

    const cadData = (cadRes.data || []) as any[]
    const usdData = (usdRes.data || []) as any[]
    const cmData = (cmRes.data || []) as any[]

    const invHeaders = ['Invoice #', 'Customer', 'Date', 'Delivery Date', 'Payment Date', 'Subtotal', 'Tax', 'Total', 'Status', 'PO Number', 'Notes']
    const cadRows = cadData.map(inv => [inv.invoice_no, inv.customers?.company_name ?? '', inv.issued_at?.slice(0, 10) ?? '', inv.delivery_date ?? '', inv.payment_date ?? '', inv.subtotal_cad, inv.tax_amount_cad, inv.total_cad, inv.status, inv.po_number ?? '', inv.notes ?? ''])
    const cadTotals = cadData.reduce((acc, inv) => ({ sub: acc.sub + (inv.subtotal_cad || 0), tax: acc.tax + (inv.tax_amount_cad || 0), total: acc.total + (inv.total_cad || 0) }), { sub: 0, tax: 0, total: 0 })
    const cadTotalRow = ['TOTAL', '', '', '', '', cadTotals.sub, cadTotals.tax, cadTotals.total, '', '', '']

    const usdRows = usdData.map(inv => [inv.invoice_no, inv.customers?.company_name ?? '', inv.issued_at?.slice(0, 10) ?? '', inv.delivery_date ?? '', inv.payment_date ?? '', inv.subtotal_cad, inv.tax_amount_cad, inv.total_cad, inv.status, inv.po_number ?? '', inv.notes ?? ''])
    const usdTotals = usdData.reduce((acc, inv) => ({ sub: acc.sub + (inv.subtotal_cad || 0), tax: acc.tax + (inv.tax_amount_cad || 0), total: acc.total + (inv.total_cad || 0) }), { sub: 0, tax: 0, total: 0 })
    const usdTotalRow = ['TOTAL', '', '', '', '', usdTotals.sub, usdTotals.tax, usdTotals.total, '', '', '']

    const cmHeaders = ['Credit Memo #', 'Customer', 'Date', 'Applied Date', 'Subtotal', 'Tax', 'Total', 'Status', 'Notes']
    const cmRows = cmData.map(cm => [cm.memo_no, cm.customers?.company_name ?? '', cm.issued_at?.slice(0, 10) ?? '', cm.applied_date ?? '', cm.subtotal_cad, cm.tax_amount_cad, cm.total_cad, cm.status, cm.notes ?? ''])
    const cmTotals = cmData.reduce((acc, cm) => ({ sub: acc.sub + (cm.subtotal_cad || 0), tax: acc.tax + (cm.tax_amount_cad || 0), total: acc.total + (cm.total_cad || 0) }), { sub: 0, tax: 0, total: 0 })
    const cmTotalRow = ['TOTAL', '', '', '', cmTotals.sub, cmTotals.tax, cmTotals.total, '', '']

    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([invHeaders, ...cadRows, cadTotalRow]), 'Invoices (CAD)')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([invHeaders, ...usdRows, usdTotalRow]), 'Invoices (USD)')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([cmHeaders, ...cmRows, cmTotalRow]), 'Credit Memos')
    XLSX.writeFile(wb, `invoices_${selectedYear}.xlsx`)
  }

  return (
    <MainLayout>
      <style>{`
        @media (max-width: 640px) {
          .modal-overlay { align-items: flex-start !important; padding: 0 !important; }
          .modal-box { border-radius: 0 !important; margin: 0 !important; width: 100% !important; max-width: 100% !important; min-height: 100svh; }
          .modal-grid-2, .modal-grid-3 { grid-template-columns: 1fr !important; }
        }
      `}</style>
      {/* 탭 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <div style={{ display: 'flex', gap: '4px', background: '#f1f5f9', borderRadius: '10px', padding: '4px' }}>
          {(['invoices', 'credit_memos', 'invoices_us'] as const).map(tab => (
            <button key={tab} onClick={() => { setActiveTab(tab); router.replace(`?tab=${tab}`) }} style={{ padding: '8px 20px', borderRadius: '7px', border: 'none', cursor: 'pointer', fontSize: '14px', fontWeight: '500', background: activeTab === tab ? '#fff' : 'transparent', color: activeTab === tab ? '#1e293b' : '#64748b', boxShadow: activeTab === tab ? '0 1px 4px rgba(0,0,0,0.08)' : 'none', transition: 'all 0.15s' }}>
              {tab === 'invoices' ? 'Invoices' : tab === 'credit_memos' ? 'Credit Memos' : 'Invoices (US)'}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <select value={selectedYear} onChange={e => setSelectedYear(Number(e.target.value))} style={{ padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '8px', fontSize: '14px', color: '#374151', outline: 'none', background: '#fff' }}>
            {Array.from({ length: 21 }, (_, i) => 2020 + i).map(y => <option key={y} value={y}>{y}</option>)}
          </select>
          <button onClick={handleExport} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#fff', color: '#374151', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 16px', fontSize: '14px', fontWeight: '500', cursor: 'pointer' }}>
            <Download size={15} /> Export Excel
          </button>
          <button onClick={handleDownloadAllPDFs} disabled={downloadingAllPDFs}
            style={{ display: 'flex', alignItems: 'center', gap: '8px', background: downloadingAllPDFs ? '#f1f5f9' : '#fff', color: downloadingAllPDFs ? '#94a3b8' : '#374151', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 16px', fontSize: '14px', fontWeight: '500', cursor: downloadingAllPDFs ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap' }}>
            <Download size={15} /> {downloadingAllPDFs ? 'Preparing PDFs...' : `Download All PDFs (${selectedYear})`}
          </button>
        </div>
      </div>

      {/* ── INVOICES TAB ── */}
      {activeTab === 'invoices' && <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 16px', width: '260px' }}>
            <Search size={16} color='#94a3b8' />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder='Search invoices...' style={{ border: 'none', outline: 'none', fontSize: '14px', width: '100%' }} />
          </div>
          <select value={filterCustomer} onChange={e => setFilterCustomer(e.target.value)} style={{ height: '40px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0 12px', fontSize: '14px', color: filterCustomer ? '#1e293b' : '#94a3b8', cursor: 'pointer', outline: 'none' }}>
            <option value=''>All Customers</option>
            {customers.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
          </select>
          <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} style={{ height: '40px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0 12px', fontSize: '14px', color: filterStatus ? '#1e293b' : '#94a3b8', cursor: 'pointer', outline: 'none' }}>
            <option value=''>All Statuses</option>
            <option value='draft'>Draft</option>
            <option value='sent'>Sent</option>
            <option value='paid'>Paid</option>
          </select>
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button onClick={() => { setShowImportModal(true); setImportRows([]); setImportStatus('') }} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#fff', color: '#374151', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 16px', fontSize: '14px', fontWeight: '500', cursor: 'pointer' }}>
            <Upload size={15} /> Import
          </button>
          <button onClick={() => openNewInvoiceModal('CAD')} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: '8px', padding: '10px 20px', fontSize: '14px', fontWeight: '500', cursor: 'pointer' }}>
            <Plus size={16} /> New Invoice
          </button>
        </div>
      </div>

      {unpaidTotal > 0 && (
        <div style={{ marginBottom: '16px', padding: '14px 20px', background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontSize: '13px', fontWeight: '600', color: '#c2410c' }}>
            Unpaid (Sent) — {unpaidCount} invoice{unpaidCount !== 1 ? 's' : ''}
          </div>
          <div style={{ fontSize: '16px', fontWeight: '700', color: '#c2410c' }}>
            ${formatCurrency(unpaidTotal)} CAD
          </div>
        </div>
      )}

      <div style={{ background: '#fff', borderRadius: '12px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
              {['Invoice #', 'Customer', 'Date', 'Subtotal', 'TAX', 'Total', 'Status', 'Delivery Date', 'Payment Date', ''].map(h => (
                <th key={h} style={{ padding: '12px 16px', textAlign: 'left', fontSize: '12px', fontWeight: '600', color: '#64748b', textTransform: 'uppercase' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>Loading...</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={8} style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>
                <FileText size={32} color='#e2e8f0' style={{ display: 'block', margin: '0 auto 8px' }} />
                No invoices yet
              </td></tr>
            ) : filtered.map(inv => (
              <tr key={inv.id} style={{ borderBottom: '1px solid #f1f5f9', background: inv.status === 'sent' ? '#fff7ed' : undefined }}>
                <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', borderLeft: inv.status === 'sent' ? '3px solid #f97316' : '3px solid transparent' }}>
                  <span onClick={() => openEditModal(inv)} style={{ color: '#2563eb', cursor: 'pointer', textDecoration: 'underline' }}>{inv.invoice_no}</span>
                </td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1e293b' }}>{inv.customers?.company_name}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#64748b' }}>{formatTorontoDate(inv.issued_at)}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1e293b' }}>${formatCurrency(inv.subtotal_cad)}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#64748b' }}>${formatCurrency(inv.tax_amount_cad)}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', color: '#1e293b' }}>${formatCurrency(inv.total_cad)} CAD</td>
                <td style={{ padding: '12px 16px' }}>
                  <select value={inv.status} onChange={e => updateStatus(inv.id, e.target.value)} style={{ background: statusColor[inv.status]?.bg, color: statusColor[inv.status]?.color, border: 'none', borderRadius: '20px', padding: '2px 10px', fontSize: '12px', fontWeight: '500', cursor: 'pointer', outline: 'none' }}>
                    <option value='draft'>Draft</option>
                    <option value='sent'>Sent</option>
                    <option value='paid'>Paid</option>
                  </select>
                </td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#2563eb' }}><span onClick={() => { setDeliveryInfo({ invoiceId: inv.id, date: inv.delivery_date || getLocalDateString() }); setShowDeliveryModal(true) }} style={{ cursor: 'pointer', textDecoration: inv.delivery_date ? 'underline' : 'none' }}>{inv.delivery_date ? inv.delivery_date : <button style={{ background: '#eff6ff', color: '#2563eb', border: 'none', borderRadius: '6px', padding: '3px 8px', fontSize: '11px', cursor: 'pointer' }}>+ Add</button>}</span></td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#16a34a' }}><span onClick={() => { setPaymentInfo({ invoiceId: inv.id, date: inv.payment_date || getLocalDateString() }); setShowPaymentModal(true) }} style={{ cursor: 'pointer', textDecoration: inv.payment_date ? 'underline' : 'none' }}>{inv.payment_date || '-'}</span></td>
                <td style={{ padding: '12px 16px' }}>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button onClick={() => handleDownloadPDF(inv)} style={{ display: 'flex', alignItems: 'center', gap: '4px', background: '#eff6ff', color: '#2563eb', border: 'none', borderRadius: '6px', padding: '6px 12px', fontSize: '12px', cursor: 'pointer', fontWeight: '500' }}>
                      <Download size={12} /> PDF
                    </button>
                    <button onClick={() => handleDelete(inv.id)} style={{ display: 'flex', alignItems: 'center', background: '#fef2f2', color: '#dc2626', border: 'none', borderRadius: '6px', padding: '6px 8px', fontSize: '12px', cursor: 'pointer' }}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          {filtered.length > 0 && (
            <tfoot>
              <tr style={{ background: '#f8fafc', borderTop: '2px solid #e2e8f0' }}>
                <td colSpan={3} style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#64748b' }}>
                  {filtered.length} record{filtered.length !== 1 ? 's' : ''}
                </td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#374151', whiteSpace: 'nowrap' }}>${formatCurrency(filteredSubtotal)}</td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#374151', whiteSpace: 'nowrap' }}>${formatCurrency(filteredHST)}</td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '700', color: '#1e293b', whiteSpace: 'nowrap' }}>${formatCurrency(filteredTotal)} CAD</td>
                <td colSpan={4} />
              </tr>
            </tfoot>
          )}
        </table>
        </div>
      </div>
      </> /* end invoices tab */}

      {/* ── CREDIT MEMOS TAB ── */}
      {activeTab === 'credit_memos' && <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 16px', width: '260px' }}>
            <Search size={16} color='#94a3b8' />
            <input value={cmSearch} onChange={e => setCmSearch(e.target.value)} placeholder='Search credit memos...' style={{ border: 'none', outline: 'none', fontSize: '14px', width: '100%' }} />
          </div>
          <select value={cmFilterCustomer} onChange={e => setCmFilterCustomer(e.target.value)} style={{ height: '40px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0 12px', fontSize: '14px', color: cmFilterCustomer ? '#1e293b' : '#94a3b8', cursor: 'pointer', outline: 'none' }}>
            <option value=''>All Customers</option>
            {customers.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
          </select>
          <select value={cmFilterStatus} onChange={e => setCmFilterStatus(e.target.value)} style={{ height: '40px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0 12px', fontSize: '14px', color: cmFilterStatus ? '#1e293b' : '#94a3b8', cursor: 'pointer', outline: 'none' }}>
            <option value=''>All Statuses</option>
            <option value='draft'>Draft</option>
            <option value='sent'>Sent</option>
            <option value='applied'>Applied</option>
          </select>
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button onClick={() => { setShowCmImportModal(true); setCmImportRows([]); setCmImportStatus('') }} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#fff', color: '#374151', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 16px', fontSize: '14px', fontWeight: '500', cursor: 'pointer' }}>
            <Upload size={15} /> Import
          </button>
          <button onClick={openNewCmModal} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#7c3aed', color: '#fff', border: 'none', borderRadius: '8px', padding: '10px 20px', fontSize: '14px', fontWeight: '500', cursor: 'pointer' }}>
            <Plus size={16} /> New Credit Memo
          </button>
        </div>
      </div>

      <div style={{ background: '#fff', borderRadius: '12px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
              {['CREDIT MEMO #', 'Customer', 'Date', 'Subtotal', 'TAX', 'Total', 'Status', 'Applied Date', ''].map(h => (
                <th key={h} style={{ padding: '12px 16px', textAlign: 'left', fontSize: '12px', fontWeight: '600', color: '#64748b', textTransform: 'uppercase' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>Loading...</td></tr>
            ) : filteredCm.length === 0 ? (
              <tr><td colSpan={8} style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>
                <FileText size={32} color='#e2e8f0' style={{ display: 'block', margin: '0 auto 8px' }} />
                No credit memos yet
              </td></tr>
            ) : filteredCm.map(cm => (
              <tr key={cm.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600' }}>
                  <span onClick={() => openEditCm(cm)} style={{ color: '#7c3aed', cursor: 'pointer', textDecoration: 'underline' }}>{cm.memo_no}</span>
                </td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1e293b' }}>{cm.customers?.company_name}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#64748b' }}>{formatTorontoDate(cm.issued_at)}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1e293b' }}>${formatCurrency(cm.subtotal_cad)}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#64748b' }}>${formatCurrency(cm.tax_amount_cad)}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', color: '#1e293b' }}>${formatCurrency(cm.total_cad)} CAD</td>
                <td style={{ padding: '12px 16px' }}>
                  <select value={cm.status} onChange={e => updateCmStatus(cm.id, e.target.value)} style={{ background: cmStatusColor[cm.status]?.bg, color: cmStatusColor[cm.status]?.color, border: 'none', borderRadius: '20px', padding: '2px 10px', fontSize: '12px', fontWeight: '500', cursor: 'pointer', outline: 'none' }}>
                    <option value='draft'>Draft</option>
                    <option value='issued'>Issued</option>
                    <option value='applied'>Applied</option>
                    <option value='void'>Void</option>
                  </select>
                </td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#7c3aed' }}>
                  <span onClick={() => { setAppliedInfo({ memoId: cm.id, date: cm.applied_date || getLocalDateString() }); setShowAppliedModal(true) }} style={{ cursor: 'pointer', textDecoration: cm.applied_date ? 'underline' : 'none' }}>
                    {cm.applied_date || '-'}
                  </span>
                </td>
                <td style={{ padding: '12px 16px' }}>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button onClick={() => handleCmDownloadPDF(cm)} style={{ display: 'flex', alignItems: 'center', gap: '4px', background: '#f5f3ff', color: '#7c3aed', border: 'none', borderRadius: '6px', padding: '6px 12px', fontSize: '12px', cursor: 'pointer', fontWeight: '500' }}>
                      <Download size={12} /> PDF
                    </button>
                    <button onClick={() => handleCmDelete(cm.id)} style={{ display: 'flex', alignItems: 'center', background: '#fef2f2', color: '#dc2626', border: 'none', borderRadius: '6px', padding: '6px 8px', fontSize: '12px', cursor: 'pointer' }}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          {filteredCm.length > 0 && (
            <tfoot>
              <tr style={{ background: '#f8fafc', borderTop: '2px solid #e2e8f0' }}>
                <td colSpan={3} style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#64748b' }}>
                  {filteredCm.length} record{filteredCm.length !== 1 ? 's' : ''}
                </td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#374151', whiteSpace: 'nowrap' }}>${formatCurrency(filteredCmSubtotal)}</td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#374151', whiteSpace: 'nowrap' }}>${formatCurrency(filteredCmHST)}</td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '700', color: '#1e293b', whiteSpace: 'nowrap' }}>${formatCurrency(filteredCmTotal)} CAD</td>
                <td colSpan={3} />
              </tr>
            </tfoot>
          )}
        </table>
        </div>
      </div>
      </> /* end credit memos tab */}

      {/* ── INVOICES (US) TAB ── */}
      {activeTab === 'invoices_us' && <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 16px', width: '260px' }}>
            <Search size={16} color='#94a3b8' />
            <input value={usSearch} onChange={e => setUsSearch(e.target.value)} placeholder='Search invoices (US)...' style={{ border: 'none', outline: 'none', fontSize: '14px', width: '100%' }} />
          </div>
          <select value={usFilterCustomer} onChange={e => setUsFilterCustomer(e.target.value)} style={{ height: '40px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0 12px', fontSize: '14px', color: usFilterCustomer ? '#1e293b' : '#94a3b8', cursor: 'pointer', outline: 'none' }}>
            <option value=''>All Customers</option>
            {customers.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
          </select>
          <select value={usFilterStatus} onChange={e => setUsFilterStatus(e.target.value)} style={{ height: '40px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0 12px', fontSize: '14px', color: usFilterStatus ? '#1e293b' : '#94a3b8', cursor: 'pointer', outline: 'none' }}>
            <option value=''>All Statuses</option>
            <option value='draft'>Draft</option>
            <option value='sent'>Sent</option>
            <option value='paid'>Paid</option>
          </select>
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button onClick={() => { setShowUsImportModal(true); setUsImportRows([]); setUsImportStatus('') }} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#fff', color: '#374151', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 16px', fontSize: '14px', fontWeight: '500', cursor: 'pointer' }}>
            <Upload size={15} /> Import
          </button>
          <button onClick={() => openNewInvoiceModal('USD')} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#0369a1', color: '#fff', border: 'none', borderRadius: '8px', padding: '10px 20px', fontSize: '14px', fontWeight: '500', cursor: 'pointer' }}>
            <Plus size={16} /> New Invoice (US)
          </button>
        </div>
      </div>

      <div style={{ background: '#fff', borderRadius: '12px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
              {['Invoice #', 'Customer', 'Date', 'Subtotal', 'Tax', 'Total', 'Wire Fee', 'Received', 'Status', 'Delivery Date', 'Payment Date', ''].map(h => (
                <th key={h} style={{ padding: '12px 16px', textAlign: 'left', fontSize: '12px', fontWeight: '600', color: '#64748b', textTransform: 'uppercase' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={10} style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>Loading...</td></tr>
            ) : filteredUs.length === 0 ? (
              <tr><td colSpan={10} style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>
                <FileText size={32} color='#e2e8f0' style={{ display: 'block', margin: '0 auto 8px' }} />
                No US invoices yet
              </td></tr>
            ) : filteredUs.map(inv => (
              <tr key={inv.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600' }}>
                  <span onClick={() => { setInvoiceCurrency('USD'); openEditModal(inv) }} style={{ color: '#0369a1', cursor: 'pointer', textDecoration: 'underline' }}>{inv.invoice_no}</span>
                </td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1e293b' }}>{inv.customers?.company_name}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#64748b' }}>{formatTorontoDate(inv.issued_at)}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1e293b' }}>${formatCurrency(inv.subtotal_cad)}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#64748b' }}>${formatCurrency(inv.tax_amount_cad)}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', color: '#1e293b' }}>${formatCurrency(inv.total_cad)} USD</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#64748b' }}>{inv.wire_fee ? `-$${formatCurrency(inv.wire_fee)}` : '-'}</td>
                <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', color: '#0369a1' }}>{inv.received_amount ? `$${formatCurrency(inv.received_amount)}` : '-'}</td>
                <td style={{ padding: '12px 16px' }}>
                  <select value={inv.status} onChange={e => updateStatus(inv.id, e.target.value)} style={{ background: statusColor[inv.status]?.bg, color: statusColor[inv.status]?.color, border: 'none', borderRadius: '20px', padding: '2px 10px', fontSize: '12px', fontWeight: '500', cursor: 'pointer', outline: 'none' }}>
                    <option value='draft'>Draft</option>
                    <option value='sent'>Sent</option>
                    <option value='paid'>Paid</option>
                  </select>
                </td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#0369a1' }}><span onClick={() => { setDeliveryInfo({ invoiceId: inv.id, date: inv.delivery_date || getLocalDateString() }); setShowDeliveryModal(true) }} style={{ cursor: 'pointer', textDecoration: inv.delivery_date ? 'underline' : 'none' }}>{inv.delivery_date ? inv.delivery_date : <button style={{ background: '#e0f2fe', color: '#0369a1', border: 'none', borderRadius: '6px', padding: '3px 8px', fontSize: '11px', cursor: 'pointer' }}>+ Add</button>}</span></td>
                <td style={{ padding: '12px 16px', fontSize: '13px', color: '#16a34a' }}><span onClick={() => { setPaymentInfo({ invoiceId: inv.id, date: inv.payment_date || getLocalDateString() }); setShowPaymentModal(true) }} style={{ cursor: 'pointer', textDecoration: inv.payment_date ? 'underline' : 'none' }}>{inv.payment_date || '-'}</span></td>
                <td style={{ padding: '12px 16px' }}>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button onClick={() => handleDownloadPDF(inv)} style={{ display: 'flex', alignItems: 'center', gap: '4px', background: '#e0f2fe', color: '#0369a1', border: 'none', borderRadius: '6px', padding: '6px 12px', fontSize: '12px', cursor: 'pointer', fontWeight: '500' }}>
                      <Download size={12} /> PDF
                    </button>
                    <button onClick={() => handleDelete(inv.id)} style={{ display: 'flex', alignItems: 'center', background: '#fef2f2', color: '#dc2626', border: 'none', borderRadius: '6px', padding: '6px 8px', fontSize: '12px', cursor: 'pointer' }}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          {filteredUs.length > 0 && (
            <tfoot>
              <tr style={{ background: '#f8fafc', borderTop: '2px solid #e2e8f0' }}>
                <td colSpan={3} style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#64748b' }}>
                  {filteredUs.length} record{filteredUs.length !== 1 ? 's' : ''}
                </td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#374151', whiteSpace: 'nowrap' }}>${formatCurrency(filteredUsSubtotal)}</td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#374151', whiteSpace: 'nowrap' }}>${formatCurrency(filteredUsHST)}</td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '700', color: '#1e293b', whiteSpace: 'nowrap' }}>${formatCurrency(filteredUsTotal)} USD</td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '600', color: '#64748b', whiteSpace: 'nowrap' }}>{filteredUsWireFee > 0 ? `-$${formatCurrency(filteredUsWireFee)}` : '-'}</td>
                <td style={{ padding: '10px 16px', fontSize: '13px', fontWeight: '700', color: '#0369a1', whiteSpace: 'nowrap' }}>{filteredUsReceived > 0 ? `$${formatCurrency(filteredUsReceived)}` : '-'}</td>
                <td colSpan={4} />
              </tr>
            </tfoot>
          )}
        </table>
        </div>
      </div>
      </> /* end invoices_us tab */}

      {showImportModal && (
        <div className="modal-overlay" onClick={() => setShowImportModal(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300, overflowY: 'auto' }}>
          <div className="modal-box" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '12px', padding: '28px', width: '100%', maxWidth: '540px', maxHeight: '90vh', overflowY: 'auto', margin: '20px auto' }}>
            <h2 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '6px' }}>Import Invoices from Excel</h2>
            <p style={{ fontSize: '13px', color: '#64748b', marginBottom: '20px' }}>Import historical invoice data. Existing invoice numbers will be skipped.</p>

            <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '14px 16px', marginBottom: '20px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '8px' }}>Required columns in your Excel file:</div>
              <div className="modal-grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 16px' }}>
                {['Invoice #', 'Customer Name', 'Date (YYYY-MM-DD)', 'SKU', 'Qty', 'Unit Price CAD'].map(col => (
                  <div key={col} style={{ fontSize: '12px', color: '#2563eb', fontFamily: 'monospace' }}>• {col}</div>
                ))}
              </div>
              <div style={{ fontSize: '13px', fontWeight: '500', color: '#374151', marginTop: '10px', marginBottom: '4px' }}>Optional columns:</div>
              <div className="modal-grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 16px' }}>
                {['PO #', 'Status (draft/sent/paid)', 'Delivery Date', 'Payment Date', 'Notes', 'Tax Rate % (default 13)'].map(col => (
                  <div key={col} style={{ fontSize: '12px', color: '#64748b', fontFamily: 'monospace' }}>• {col}</div>
                ))}
              </div>
              <button onClick={downloadTemplate} style={{ marginTop: '12px', display: 'flex', alignItems: 'center', gap: '6px', background: '#eff6ff', color: '#2563eb', border: 'none', borderRadius: '6px', padding: '7px 14px', fontSize: '12px', cursor: 'pointer', fontWeight: '500' }}>
                <Download size={13} /> Download Template
              </button>
            </div>

            <div
              onClick={() => importFileRef.current?.click()}
              style={{ border: '2px dashed #e2e8f0', borderRadius: '8px', padding: '28px', textAlign: 'center', cursor: 'pointer', marginBottom: '16px', background: importRows.length > 0 ? '#f0fdf4' : '#fafafa' }}
            >
              <Upload size={24} color={importRows.length > 0 ? '#16a34a' : '#94a3b8'} style={{ display: 'block', margin: '0 auto 8px' }} />
              {importRows.length > 0 ? (
                <div style={{ fontSize: '14px', color: '#16a34a', fontWeight: '500' }}>{importRows.length} rows loaded — click to change file</div>
              ) : (
                <div style={{ fontSize: '14px', color: '#64748b' }}>Click to select .xlsx or .xls file</div>
              )}
              <input ref={importFileRef} type='file' accept='.xlsx,.xls' onChange={handleFileSelect} style={{ display: 'none' }} />
            </div>

            {importRows.length > 0 && !importStatus && (
              <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px', fontSize: '13px', color: '#374151' }}>
                Preview: <strong>{importRows.length}</strong> rows, <strong>{new Set(importRows.map((r: any) => r['Invoice #'])).size}</strong> unique invoice numbers
              </div>
            )}

            {importStatus && (
              <div style={{ background: importStatus.includes('error') || importStatus.includes('skipped') && !importStatus.includes('0 skipped') ? '#fef2f2' : '#f0fdf4', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px', fontSize: '12px', color: '#374151', whiteSpace: 'pre-wrap', fontFamily: 'monospace', maxHeight: '140px', overflowY: 'auto' }}>
                {importStatus}
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setShowImportModal(false); setImportRows([]); setImportStatus('') }} style={{ padding: '8px 20px', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', cursor: 'pointer', fontSize: '14px' }}>Close</button>
              <button onClick={handleImport} disabled={importRows.length === 0 || importing} style={{ padding: '8px 20px', background: importing ? '#94a3b8' : '#2563eb', color: '#fff', border: 'none', borderRadius: '6px', cursor: importRows.length === 0 || importing ? 'not-allowed' : 'pointer', fontSize: '14px', fontWeight: '500' }}>
                {importing ? 'Importing...' : `Import ${importRows.length > 0 ? new Set(importRows.map((r: any) => r['Invoice #'])).size + ' invoices' : ''}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {showCmImportModal && (
        <div className="modal-overlay" onClick={() => setShowCmImportModal(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300, overflowY: 'auto' }}>
          <div className="modal-box" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '12px', padding: '28px', width: '100%', maxWidth: '540px', maxHeight: '90vh', overflowY: 'auto', margin: '20px auto' }}>
            <h2 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '6px' }}>Import Credit Memos from Excel</h2>
            <p style={{ fontSize: '13px', color: '#64748b', marginBottom: '20px' }}>Import historical credit memo data. Existing memo numbers will be skipped.</p>

            <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '14px 16px', marginBottom: '20px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '8px' }}>Required columns in your Excel file:</div>
              <div className="modal-grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 16px' }}>
                {['Credit Memo #', 'Customer Name', 'Date (YYYY-MM-DD)', 'SKU', 'Qty', 'Unit Price CAD'].map(col => (
                  <div key={col} style={{ fontSize: '12px', color: '#7c3aed', fontFamily: 'monospace' }}>• {col}</div>
                ))}
              </div>
              <div style={{ fontSize: '13px', fontWeight: '500', color: '#374151', marginTop: '10px', marginBottom: '4px' }}>Optional columns:</div>
              <div className="modal-grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 16px' }}>
                {['Reference #', 'Status (draft/sent/applied)', 'Applied Date', 'Notes', 'Tax Rate % (default 13)'].map(col => (
                  <div key={col} style={{ fontSize: '12px', color: '#64748b', fontFamily: 'monospace' }}>• {col}</div>
                ))}
              </div>
              <button onClick={downloadCmTemplate} style={{ marginTop: '12px', display: 'flex', alignItems: 'center', gap: '6px', background: '#f5f3ff', color: '#7c3aed', border: 'none', borderRadius: '6px', padding: '7px 14px', fontSize: '12px', cursor: 'pointer', fontWeight: '500' }}>
                <Download size={13} /> Download Template
              </button>
            </div>

            <div
              onClick={() => cmImportFileRef.current?.click()}
              style={{ border: '2px dashed #e2e8f0', borderRadius: '8px', padding: '28px', textAlign: 'center', cursor: 'pointer', marginBottom: '16px', background: cmImportRows.length > 0 ? '#f5f3ff' : '#fafafa' }}
            >
              <Upload size={24} color={cmImportRows.length > 0 ? '#7c3aed' : '#94a3b8'} style={{ display: 'block', margin: '0 auto 8px' }} />
              {cmImportRows.length > 0 ? (
                <div style={{ fontSize: '14px', color: '#7c3aed', fontWeight: '500' }}>{cmImportRows.length} rows loaded — click to change file</div>
              ) : (
                <div style={{ fontSize: '14px', color: '#64748b' }}>Click to select .xlsx or .xls file</div>
              )}
              <input ref={cmImportFileRef} type='file' accept='.xlsx,.xls' onChange={handleCmFileSelect} style={{ display: 'none' }} />
            </div>

            {cmImportRows.length > 0 && !cmImportStatus && (
              <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px', fontSize: '13px', color: '#374151' }}>
                Preview: <strong>{cmImportRows.length}</strong> rows, <strong>{new Set(cmImportRows.map((r: any) => r['Credit Memo #'])).size}</strong> unique credit memo numbers
              </div>
            )}

            {cmImportStatus && (
              <div style={{ background: cmImportStatus.includes('error') || (cmImportStatus.includes('skipped') && !cmImportStatus.includes('0 skipped')) ? '#fef2f2' : '#f5f3ff', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px', fontSize: '12px', color: '#374151', whiteSpace: 'pre-wrap', fontFamily: 'monospace', maxHeight: '140px', overflowY: 'auto' }}>
                {cmImportStatus}
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setShowCmImportModal(false); setCmImportRows([]); setCmImportStatus('') }} style={{ padding: '8px 20px', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', cursor: 'pointer', fontSize: '14px' }}>Close</button>
              <button onClick={handleCmImport} disabled={cmImportRows.length === 0 || cmImporting} style={{ padding: '8px 20px', background: cmImporting ? '#a78bfa' : '#7c3aed', color: '#fff', border: 'none', borderRadius: '6px', cursor: cmImportRows.length === 0 || cmImporting ? 'not-allowed' : 'pointer', fontSize: '14px', fontWeight: '500' }}>
                {cmImporting ? 'Importing...' : `Import ${cmImportRows.length > 0 ? new Set(cmImportRows.map((r: any) => r['Credit Memo #'])).size + ' credit memos' : ''}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {showUsImportModal && (
        <div className="modal-overlay" onClick={() => setShowUsImportModal(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300, overflowY: 'auto' }}>
          <div className="modal-box" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '12px', padding: '28px', width: '100%', maxWidth: '540px', maxHeight: '90vh', overflowY: 'auto', margin: '20px auto' }}>
            <h2 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '6px' }}>Import US Invoices from Excel</h2>
            <p style={{ fontSize: '13px', color: '#64748b', marginBottom: '20px' }}>Import historical US invoice data. Existing invoice numbers will be skipped.</p>

            <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '14px 16px', marginBottom: '20px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '8px' }}>Required columns in your Excel file:</div>
              <div className="modal-grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 16px' }}>
                {['Invoice #', 'Customer Name', 'Date (YYYY-MM-DD)', 'SKU', 'Qty', 'Unit Price USD'].map(col => (
                  <div key={col} style={{ fontSize: '12px', color: '#0369a1', fontFamily: 'monospace' }}>• {col}</div>
                ))}
              </div>
              <div style={{ fontSize: '13px', fontWeight: '500', color: '#374151', marginTop: '10px', marginBottom: '4px' }}>Optional columns:</div>
              <div className="modal-grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 16px' }}>
                {['PO #', 'Status (draft/sent/paid)', 'Delivery Date', 'Payment Date', 'Notes', 'Tax Rate % (default 0)'].map(col => (
                  <div key={col} style={{ fontSize: '12px', color: '#64748b', fontFamily: 'monospace' }}>• {col}</div>
                ))}
              </div>
              <button onClick={downloadUsTemplate} style={{ marginTop: '12px', display: 'flex', alignItems: 'center', gap: '6px', background: '#e0f2fe', color: '#0369a1', border: 'none', borderRadius: '6px', padding: '7px 14px', fontSize: '12px', cursor: 'pointer', fontWeight: '500' }}>
                <Download size={13} /> Download Template
              </button>
            </div>

            <div
              onClick={() => usImportFileRef.current?.click()}
              style={{ border: '2px dashed #e2e8f0', borderRadius: '8px', padding: '28px', textAlign: 'center', cursor: 'pointer', marginBottom: '16px', background: usImportRows.length > 0 ? '#f0fdf4' : '#fafafa' }}
            >
              <Upload size={24} color={usImportRows.length > 0 ? '#16a34a' : '#94a3b8'} style={{ display: 'block', margin: '0 auto 8px' }} />
              {usImportRows.length > 0 ? (
                <div style={{ fontSize: '14px', color: '#16a34a', fontWeight: '500' }}>{usImportRows.length} rows loaded — click to change file</div>
              ) : (
                <div style={{ fontSize: '14px', color: '#64748b' }}>Click to select .xlsx or .xls file</div>
              )}
              <input ref={usImportFileRef} type='file' accept='.xlsx,.xls' onChange={handleUsFileSelect} style={{ display: 'none' }} />
            </div>

            {usImportRows.length > 0 && !usImportStatus && (
              <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px', fontSize: '13px', color: '#374151' }}>
                Preview: <strong>{usImportRows.length}</strong> rows, <strong>{new Set(usImportRows.map((r: any) => r['Invoice #'])).size}</strong> unique invoice numbers
              </div>
            )}

            {usImportStatus && (
              <div style={{ background: usImportStatus.includes('error') || usImportStatus.includes('skipped') && !usImportStatus.includes('0 skipped') ? '#fef2f2' : '#f0fdf4', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px', fontSize: '12px', color: '#374151', whiteSpace: 'pre-wrap', fontFamily: 'monospace', maxHeight: '140px', overflowY: 'auto' }}>
                {usImportStatus}
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setShowUsImportModal(false); setUsImportRows([]); setUsImportStatus('') }} style={{ padding: '8px 20px', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', cursor: 'pointer', fontSize: '14px' }}>Close</button>
              <button onClick={handleUsImport} disabled={usImportRows.length === 0 || usImporting} style={{ padding: '8px 20px', background: usImporting ? '#94a3b8' : '#0369a1', color: '#fff', border: 'none', borderRadius: '6px', cursor: usImportRows.length === 0 || usImporting ? 'not-allowed' : 'pointer', fontSize: '14px', fontWeight: '500' }}>
                {usImporting ? 'Importing...' : `Import ${usImportRows.length > 0 ? new Set(usImportRows.map((r: any) => r['Invoice #'])).size + ' invoices' : ''}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDeliveryModal && (
        <div className="modal-overlay" onClick={() => setShowDeliveryModal(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300, overflowY: 'auto' }}>
          <div className="modal-box" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '12px', padding: '24px', width: '100%', maxWidth: '360px', margin: '20px auto' }}>
            <h2 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '8px' }}>Delivery Date</h2>
            <p style={{ fontSize: '13px', color: '#64748b', marginBottom: '20px' }}>Select the date this order was delivered</p>
            <div style={{ marginBottom: '20px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Delivery Date</label>
              <input type='date' value={deliveryInfo.date} onChange={e => setDeliveryInfo({ ...deliveryInfo, date: e.target.value })} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <button onClick={() => setShowDeliveryModal(false)} style={{ padding: '8px 20px', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', cursor: 'pointer', fontSize: '14px' }}>Cancel</button>
              <button onClick={confirmDelivery} style={{ padding: '8px 20px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '14px', fontWeight: '500' }}>Confirm Delivery</button>
            </div>
          </div>
        </div>
      )}

      {showAppliedModal && (
        <div className="modal-overlay" onClick={() => { setShowAppliedModal(false); setAppliedError('') }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300, overflowY: 'auto' }}>
          <div className="modal-box" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '12px', padding: '24px', width: '100%', maxWidth: '360px', margin: '20px auto' }}>
            <h2 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '8px' }}>Applied Date</h2>
            <p style={{ fontSize: '13px', color: '#64748b', marginBottom: '20px' }}>Select the date this credit memo was applied</p>
            <div style={{ marginBottom: '20px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Applied Date</label>
              <input type='date' value={appliedInfo.date} onChange={e => setAppliedInfo({ ...appliedInfo, date: e.target.value })} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
            </div>
            {appliedError && (
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '10px 14px', marginBottom: '14px', fontSize: '12px', color: '#dc2626', fontFamily: 'monospace' }}>
                {appliedError}
              </div>
            )}
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setShowAppliedModal(false); setAppliedError('') }} style={{ padding: '8px 20px', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', cursor: 'pointer', fontSize: '14px' }}>Cancel</button>
              <button onClick={confirmApplied} style={{ padding: '8px 20px', background: '#7c3aed', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '14px', fontWeight: '500' }}>Confirm</button>
            </div>
          </div>
        </div>
      )}

      {showPaymentModal && (
        <div className="modal-overlay" onClick={() => setShowPaymentModal(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300, overflowY: 'auto' }}>
          <div className="modal-box" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '12px', padding: '24px', width: '100%', maxWidth: '360px', margin: '20px auto' }}>
            <h2 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '8px' }}>Payment Received</h2>
            <p style={{ fontSize: '13px', color: '#64748b', marginBottom: '20px' }}>Select the date payment was received</p>
            <div style={{ marginBottom: '20px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Payment Date</label>
              <input type='date' value={paymentInfo.date} onChange={e => setPaymentInfo({ ...paymentInfo, date: e.target.value })} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <button onClick={() => setShowPaymentModal(false)} style={{ padding: '8px 20px', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', cursor: 'pointer', fontSize: '14px' }}>Cancel</button>
              <button onClick={confirmPayment} style={{ padding: '8px 20px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '14px', fontWeight: '500' }}>Confirm Payment</button>
            </div>
          </div>
        </div>
      )}

      {/* Credit Memo 생성/수정 모달 */}
      {showCmModal && (
        <div className="modal-overlay" onClick={() => { setShowCmModal(false); setEditCm(null); setCmLineItems([]); setCmSelectedCustomer(null); setCmError('') }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, overflowY: 'auto' }}>
          <div className="modal-box" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '12px', padding: '24px', width: '100%', maxWidth: '780px', maxHeight: '92vh', overflowY: 'auto', margin: '20px auto' }}>
            <h2 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '20px' }}>
              {editCm ? `Edit Credit Memo ${editCm.memo_no}` : 'New Credit Memo'}
            </h2>
            <div className="modal-grid-2" style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr 1fr', gap: '12px', marginBottom: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Bill To / Ship To *</label>
                <select value={cmForm.customer_id} onChange={e => cmHandleCustomerChange(e.target.value)} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }}>
                  <option value=''>Select customer...</option>
                  {customers.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Date</label>
                <input type='date' value={cmForm.issued_at} onChange={e => setCmForm({ ...cmForm, issued_at: e.target.value })} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Memo #</label>
                <input value={cmForm.memo_no} onChange={e => setCmForm({ ...cmForm, memo_no: e.target.value })} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
                <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '3px' }}>Auto-generated. You may edit if needed.</div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Applied Date</label>
                <input type='date' value={cmForm.applied_date} onChange={e => setCmForm({ ...cmForm, applied_date: e.target.value })} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>REFERENCE #</label>
                <input value={cmForm.po_number} onChange={e => setCmForm({ ...cmForm, po_number: e.target.value })} placeholder='REF#' style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
              </div>
            </div>

            {cmSelectedCustomer && cmLineItems.length > 0 && (
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden', marginBottom: '16px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                      {['Item #', 'Item Description', 'Unit', 'Unit Cost', 'Qty', 'Total'].map(h => (
                        <th key={h} style={{ padding: '10px 12px', textAlign: 'left', fontSize: '11px', fontWeight: '600', color: '#64748b', textTransform: 'uppercase' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {cmLineItems.map((item, index) => (
                      <tr key={item.item_id} style={{ borderBottom: '1px solid #f1f5f9', background: item.qty > 0 ? '#faf5ff' : '#fff' }}>
                        <td style={{ padding: '8px 12px', fontSize: '12px', fontWeight: '600', color: '#7c3aed' }}>{item.item_no}</td>
                        <td style={{ padding: '8px 12px', fontSize: '12px', color: '#1e293b' }}>{item.name}</td>
                        <td style={{ padding: '8px 12px', fontSize: '12px', color: '#64748b', whiteSpace: 'nowrap' }}>{item.unit}</td>
                        <td style={{ padding: '8px 12px' }}>
                          <input type='number' value={item.unit_price} onChange={e => cmUpdateUnitPrice(index, parseFloat(e.target.value) || 0)} style={{ width: '70px', padding: '4px 8px', border: '1px solid #e2e8f0', borderRadius: '4px', fontSize: '12px', outline: 'none' }} />
                        </td>
                        <td style={{ padding: '8px 12px' }}>
                          <input type='number' value={item.qty || ''} onChange={e => cmUpdateQty(index, parseInt(e.target.value) || 0)} placeholder='0' style={{ width: '100px', padding: '4px 8px', border: item.qty > 0 ? '1px solid #7c3aed' : '1px solid #e2e8f0', borderRadius: '4px', fontSize: '12px', outline: 'none', background: item.qty > 0 ? '#faf5ff' : '#fff' }} />
                        </td>
                        <td style={{ padding: '8px 12px', fontSize: '12px', fontWeight: '600', color: item.qty > 0 ? '#7c3aed' : '#94a3b8' }}>
                          {item.qty > 0 ? `$${formatCurrency(item.total)}` : '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {!cmSelectedCustomer && (
              <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '32px', textAlign: 'center', color: '#94a3b8', fontSize: '13px', marginBottom: '16px', border: '1px dashed #e2e8f0' }}>
                Select a customer to load all items
              </div>
            )}

            <div className="modal-grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Notes</label>
                <textarea value={cmForm.notes} onChange={e => setCmForm({ ...cmForm, notes: e.target.value })} placeholder='Additional notes...' rows={3} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none', resize: 'vertical', fontFamily: 'inherit' }} />
              </div>
              <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#64748b', marginBottom: '6px' }}>
                  <span>Subtotal</span><span>${formatCurrency(cmSubtotal)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px', color: '#64748b', marginBottom: '6px' }}>
                  <span>HST</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <input value={cmForm.tax_rate} onChange={e => setCmForm({ ...cmForm, tax_rate: e.target.value })} style={{ width: '40px', padding: '2px 6px', border: '1px solid #e2e8f0', borderRadius: '4px', fontSize: '13px', outline: 'none', textAlign: 'right' }} />
                    <span>% = ${formatCurrency(cmTaxAmount)}</span>
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '15px', fontWeight: '700', color: '#1e293b', borderTop: '1px solid #e2e8f0', paddingTop: '8px' }}>
                  <span>TOTAL CREDIT</span><span>${formatCurrency(cmTotal)} CAD</span>
                </div>
              </div>
            </div>

            {cmError && (
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '10px 14px', marginBottom: '14px', fontSize: '13px', color: '#dc2626' }}>
                {cmError}
              </div>
            )}
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setShowCmModal(false); setEditCm(null); setCmLineItems([]); setCmSelectedCustomer(null); setCmError('') }} style={{ padding: '8px 20px', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', cursor: 'pointer', fontSize: '14px' }}>Cancel</button>
              <button onClick={handleCmSubmit} disabled={cmSubmitting} style={{ padding: '8px 20px', background: cmSubmitting ? '#a78bfa' : '#7c3aed', color: '#fff', border: 'none', borderRadius: '6px', cursor: cmSubmitting ? 'not-allowed' : 'pointer', fontSize: '14px', fontWeight: '500' }}>
                {cmSubmitting ? 'Saving...' : editCm ? 'Update Credit Memo' : 'Create Credit Memo'}
              </button>
            </div>
          </div>
        </div>
      )}

      {undoToast && (
        <UndoToast
          message={undoToast.message}
          onUndo={undoToast.onUndo}
          onDismiss={() => setUndoToast(null)}
        />
      )}

      {showModal && (
        <div className="modal-overlay" onClick={() => { setShowModal(false); setEditInvoice(null); setLineItems([]); setSelectedCustomer(null); setInvoiceError('') }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, overflowY: 'auto' }}>
          <div className="modal-box" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '12px', padding: '24px', width: '100%', maxWidth: '780px', maxHeight: '92vh', overflowY: 'auto', margin: '20px auto' }}>
            <h2 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '20px' }}>
              {editInvoice ? `Edit Invoice ${editInvoice.invoice_no}` : `New Invoice (${invoiceCurrency})`}
            </h2>

            <div className="modal-grid-3" style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: '12px', marginBottom: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Bill To / Ship To *</label>
                <select value={form.customer_id} onChange={e => handleCustomerChange(e.target.value)} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }}>
                  <option value=''>Select customer...</option>
                  {customers.map(c => (
                    <option key={c.id} value={c.id}>{c.company_name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Date</label>
                <input type='date' value={form.issued_at} onChange={e => setForm({ ...form, issued_at: e.target.value })} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Invoice #</label>
                <input value={form.invoice_no} onChange={e => setForm({ ...form, invoice_no: e.target.value })} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
                <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '3px' }}>Auto-generated. You may edit if needed.</div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>PO #</label>
                <input value={form.po_number} onChange={e => setForm({ ...form, po_number: e.target.value })} placeholder='PUR0000004461' style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none' }} />
              </div>
            </div>

            {selectedCustomer && (
              <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', fontSize: '13px', color: '#64748b' }}>
                Terms: <strong style={{ color: '#1e293b' }}>{selectedCustomer.payment_terms}</strong>
                {activeItems.length > 0 && <span style={{ marginLeft: '16px' }}>Total Boxes: <strong style={{ color: '#1e293b' }}>{totalBoxes}</strong> (÷36)</span>}
              </div>
            )}

            {selectedCustomer && lineItems.length > 0 && (
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden', marginBottom: '16px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                      {['Item #', 'Item Description', 'Unit', 'Unit Cost', 'Qty', 'Total'].map(h => (
                        <th key={h} style={{ padding: '10px 12px', textAlign: 'left', fontSize: '11px', fontWeight: '600', color: '#64748b', textTransform: 'uppercase' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {lineItems.map((item, index) => (
                      <tr key={item.item_id} style={{ borderBottom: '1px solid #f1f5f9', background: item.qty > 0 ? '#f0fdf4' : '#fff' }}>
                        <td style={{ padding: '8px 12px', fontSize: '12px', fontWeight: '600', color: '#2563eb' }}>{item.item_no}</td>
                        <td style={{ padding: '8px 12px', fontSize: '12px', color: '#1e293b' }}>{item.name}</td>
                        <td style={{ padding: '8px 12px', fontSize: '12px', color: '#64748b', whiteSpace: 'nowrap' }}>
                          {item.item_type === 'raw_material' ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                              <select value={item.unit} onChange={e => updateUnit(index, e.target.value)} style={{ padding: '4px 6px', border: '1px solid #e2e8f0', borderRadius: '4px', fontSize: '12px', outline: 'none' }}>
                                <option value={item.base_unit || item.unit}>{item.base_unit || item.unit}</option>
                                {ALT_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                              </select>
                              {CONTAINER_UNITS.includes(item.unit) && (
                                <input type='number' value={item.weight_per_unit_kg ?? ''} onChange={e => updateWeightPerUnit(index, parseFloat(e.target.value) || 0)} placeholder='kg/unit' title={`kg per ${item.unit}`} style={{ width: '80px', padding: '4px 6px', border: '1px solid #e2e8f0', borderRadius: '4px', fontSize: '11px', outline: 'none' }} />
                              )}
                            </div>
                          ) : item.unit}
                        </td>
                        <td style={{ padding: '8px 12px' }}>
                          <input type='number' value={item.unit_price} onChange={e => updateUnitPrice(index, parseFloat(e.target.value) || 0)} style={{ width: '70px', padding: '4px 8px', border: '1px solid #e2e8f0', borderRadius: '4px', fontSize: '12px', outline: 'none' }} />
                        </td>
                        <td style={{ padding: '8px 12px' }}>
                          <input type='number' value={item.qty || ''} onChange={e => updateQty(index, parseInt(e.target.value) || 0)} placeholder='0' style={{ width: '100px', padding: '4px 8px', border: item.qty > 0 ? '1px solid #16a34a' : '1px solid #e2e8f0', borderRadius: '4px', fontSize: '12px', outline: 'none', background: item.qty > 0 ? '#f0fdf4' : '#fff' }} />
                        </td>
                        <td style={{ padding: '8px 12px', fontSize: '12px', fontWeight: '600', color: item.qty > 0 ? '#16a34a' : '#94a3b8' }}>
                          {item.qty > 0 ? `$${formatCurrency(item.total)}` : '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {!selectedCustomer && (
              <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '32px', textAlign: 'center', color: '#94a3b8', fontSize: '13px', marginBottom: '16px', border: '1px dashed #e2e8f0' }}>
                Select a customer to load all items
              </div>
            )}

            <div className="modal-grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#374151', marginBottom: '6px' }}>Notes</label>
                <textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder='Additional notes...' rows={3} style={{ width: '100%', padding: '8px 12px', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '14px', outline: 'none', resize: 'vertical', fontFamily: 'inherit' }} />
              </div>
              <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#64748b', marginBottom: '6px' }}>
                  <span>Subtotal</span><span>${formatCurrency(subtotal)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px', color: '#64748b', marginBottom: '6px' }}>
                  <span>S & H</span>
                  <input value={form.shipping} onChange={e => setForm({ ...form, shipping: e.target.value })} style={{ width: '80px', padding: '2px 8px', border: '1px solid #e2e8f0', borderRadius: '4px', fontSize: '13px', outline: 'none', textAlign: 'right' }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px', color: '#64748b', marginBottom: '6px' }}>
                  <span>HST</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <input value={form.tax_rate} onChange={e => setForm({ ...form, tax_rate: e.target.value })} style={{ width: '40px', padding: '2px 6px', border: '1px solid #e2e8f0', borderRadius: '4px', fontSize: '13px', outline: 'none', textAlign: 'right' }} />
                    <span>% = ${formatCurrency(taxAmount)}</span>
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '15px', fontWeight: '700', color: '#1e293b', borderTop: '1px solid #e2e8f0', paddingTop: '8px' }}>
                  <span>TOTAL</span><span>${formatCurrency(total)} {invoiceCurrency}</span>
                </div>
                {invoiceCurrency === 'USD' && (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px', color: '#64748b', marginTop: '6px' }}>
                      <span>Wire Fee</span>
                      <input value={form.wire_fee} onChange={e => setForm({ ...form, wire_fee: e.target.value })} style={{ width: '80px', padding: '2px 8px', border: '1px solid #e2e8f0', borderRadius: '4px', fontSize: '13px', outline: 'none', textAlign: 'right' }} />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', fontWeight: '600', color: '#0369a1', marginTop: '4px' }}>
                      <span>Received Amount</span><span>${formatCurrency(receivedAmount)}</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            {invoiceError && (
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: '#dc2626' }}>
                {invoiceError}
              </div>
            )}

            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setShowModal(false); setEditInvoice(null); setLineItems([]); setSelectedCustomer(null); setInvoiceError('') }} style={{ padding: '8px 20px', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', cursor: 'pointer', fontSize: '14px' }}>Cancel</button>
              <button onClick={handleSubmit} style={{ padding: '8px 20px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '14px', fontWeight: '500' }}>
                {editInvoice ? 'Update Invoice' : 'Create Invoice'}
              </button>
            </div>
          </div>
        </div>
      )}
    </MainLayout>
  )
}

export default function Invoices() {
  return (
    <Suspense fallback={<div style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>Loading...</div>}>
      <InvoicesContent />
    </Suspense>
  )
}
