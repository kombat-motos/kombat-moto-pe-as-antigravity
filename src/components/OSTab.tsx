import React from 'react';
import { Search, PlusCircle, Bike, Edit, Printer, MessageCircle, Trash2 } from 'lucide-react';
import MercosulPlate, { extractPlateFromText } from './common/MercosulPlate';

interface SaleItem {
  product_id?: number;
  description: string;
  quantity: number;
  price: number;
  type?: 'Peça' | 'Serviço' | 'Serviço Principal' | 'Adicional Interno';
}

interface Sale {
  id: string;
  user_id?: string;
  customer_id?: number;
  customer_name: string;
  items: SaleItem[];
  sale_items?: SaleItem[];
  labor_value: number;
  mechanic_id?: string;
  mechanic_name?: string;
  commission: number;
  total: number;
  payment_method: 'Pix' | 'Cartão' | 'Dinheiro' | 'Fiado';
  type: 'Balcão' | 'Oficina';
  date: string;
  moto_details?: string;
  payment_status: 'Pago' | 'Pendente';
  due_date?: string;
  paid_date?: string;
  paid_total?: number;
  service_description?: string;
  whatsapp?: string;
  status?: 'Aberto' | 'Em Andamento' | 'Pronto' | 'Entregue';
  charge_type?: 'vista' | 'credito_30_dias';
}

interface Product {
  id: number;
  description: string;
  purchase_price: number;
  sale_price: number;
  stock: number;
  [key: string]: any;
}

interface OSTabProps {
  sales: Sale[];
  products: Product[];
  salesSearchTerm: string;
  globalSearchTerm: string;
  setSalesSearchTerm: (s: string) => void;
  setEditingOS: (os: Sale | null) => void;
  setOsForm: (f: any) => void;
  setIsOsModalOpen: (open: boolean) => void;
  formatBRL: (v: number) => string;
  handleEditOS: (os: Sale) => void;
  setSelectedSaleForOS: (os: Sale) => void;
  setSelectedSaleForReceipt: (os: Sale) => void;
  handleSendSaleWhatsApp: (sale: Sale) => void;
  handleUpdateOSStatus?: (osId: string, status: string) => void;
  handleDeleteSale?: (osId: string) => void;
}

const OSTab: React.FC<OSTabProps> = ({
  sales,
  products,
  salesSearchTerm,
  globalSearchTerm,
  setSalesSearchTerm,
  setEditingOS,
  setOsForm,
  setIsOsModalOpen,
  formatBRL,
  handleEditOS,
  setSelectedSaleForOS,
  setSelectedSaleForReceipt,
  handleSendSaleWhatsApp,
  handleUpdateOSStatus,
  handleDeleteSale
}) => {
  const osSales = sales.filter(s => s.type === 'Oficina');
  const [localSearch, setLocalSearch] = React.useState(salesSearchTerm);
  const debounceTimerRef = React.useRef<any>(null);

  React.useEffect(() => {
    setLocalSearch(salesSearchTerm);
  }, [salesSearchTerm]);

  const handleSearchChange = (val: string) => {
    setLocalSearch(val);
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      setSalesSearchTerm(val);
    }, 200);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Ordens de Serviço</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">Gerenciamento de manutenções e reparos</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
            <input
              type="text"
              placeholder="Buscar O.S..."
              className="pl-10 pr-4 py-2 bg-white border border-slate-400 rounded-xl focus:ring-2 focus:ring-amber-500/20 outline-none w-64 dark:bg-slate-800 dark:border-slate-700"
              value={localSearch}
              onChange={e => handleSearchChange(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
                  setSalesSearchTerm(localSearch);
                }
              }}
            />
          </div>
          <button
            onClick={() => {
              setEditingOS(null);
              setOsForm({
                customer_id: '',
                motorcycle_id: '',
                motorcycle_plate: '',
                items: [],
                selected_fixed_services: [],
                labor_value: '0',
                principal_service_desc: '',
                internal_services: [],
                mechanic_id: '',
                payment_method: 'Pix',
                status: 'Aberto',
                due_date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
                service_description: '',
                km: ''
              });
              setIsOsModalOpen(true);
            }}
            className="flex items-center gap-2 px-6 py-3 bg-amber-600 text-white rounded-2xl hover:bg-amber-700 transition-all font-bold shadow-lg shadow-amber-100"
          >
            <PlusCircle size={20} />
            Nova O.S.
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4">
        {osSales.filter(os => {
          const search = (salesSearchTerm + globalSearchTerm).toLowerCase();
          return (
            os.customer_name.toLowerCase().includes(search) ||
            os.id.toLowerCase().includes(search) ||
            os.moto_details?.toLowerCase().includes(search) ||
            os.mechanic_name?.toLowerCase().includes(search)
          );
        }).map(os => (
          <div key={os.id} className="bg-white p-6 rounded-2xl shadow-sm border border-slate-400 hover:shadow-md transition-shadow dark:bg-slate-800 dark:border-slate-700">
            <div className="flex justify-between items-start">
              <div className="flex gap-4">
                <div className="p-3 bg-amber-100 text-amber-600 rounded-xl h-fit">
                  <Bike size={24} />
                </div>
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-[10px] font-bold bg-amber-100 text-amber-600 px-2 py-0.5 rounded-full uppercase">
                      O.S. #{os.id}
                    </span>
                    <span className="text-xs text-slate-400">
                      {new Date(os.date).toLocaleDateString()} às {new Date(os.date).toLocaleTimeString()}
                    </span>
                    {os.status && (
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${os.status === 'Aberto' ? 'bg-slate-100 text-slate-600' :
                        os.status === 'Em Andamento' ? 'bg-blue-100 text-blue-600' :
                          os.status === 'Pronto' ? 'bg-rose-100 text-rose-600' :
                            'bg-indigo-100 text-indigo-600'
                        }`}>
                        {os.status}
                      </span>
                    )}
                    {os.payment_status === 'Pago' && (
                      <span className="text-[10px] font-bold bg-emerald-100 text-emerald-600 px-2 py-0.5 rounded-full uppercase">
                        PAGO
                      </span>
                    )}
                  </div>
                  <h4 className="text-lg font-bold text-slate-900 dark:text-slate-100">{os.customer_name}</h4>
                  <div className="text-sm text-slate-500 flex flex-wrap items-center gap-2 mt-1 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <Bike size={14} /> {os.moto_details}
                    </span>
                    {extractPlateFromText(os.moto_details) && (
                      <MercosulPlate value={extractPlateFromText(os.moto_details)} size="xs" />
                    )}
                  </div>
                  <div className="flex gap-4 mt-3">
                    <div className="text-xs">
                      <p className="text-slate-400 uppercase font-bold text-[9px]">Mecânico</p>
                      <p className="font-medium text-slate-700 dark:text-slate-100">{os.mechanic_name || 'Não atribuído'}</p>
                    </div>
                    <div className="text-xs">
                      <p className="text-slate-400 uppercase font-bold text-[9px]">Pagamento</p>
                      <p className="font-medium text-slate-700 dark:text-slate-100">{os.payment_method}</p>
                    </div>
                  </div>
                </div>
              </div>
              <div className="text-right">
                <p className="text-xs text-slate-400 uppercase font-bold mb-1">Total da O.S.</p>
                <p className="text-2xl font-black text-slate-900 dark:text-slate-100">{formatBRL(os.total)}</p>
                <div className="flex gap-2 mt-4 justify-end items-center">
                  {handleUpdateOSStatus && (
                    <select
                      value={os.status || 'Aberto'}
                      onChange={(e) => handleUpdateOSStatus(os.id, e.target.value)}
                      className="mr-2 px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-700 outline-none focus:ring-2 focus:ring-amber-500/20 dark:bg-slate-800 dark:border-slate-600 dark:text-slate-300"
                    >
                      <option value="Aberto">Aberto</option>
                      <option value="Em Andamento">Em Andamento</option>
                      <option value="Pronto">Pronto</option>
                      <option value="Entregue">Entregue</option>
                    </select>
                  )}
                  <button
                    onClick={() => handleEditOS(os)}
                    className="px-3 py-1.5 bg-slate-50 text-slate-600 rounded-lg text-xs font-bold hover:bg-slate-100 transition-colors flex items-center gap-1 border border-slate-400 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-700"
                  >
                    <Edit size={14} /> Editar O.S.
                  </button>
                  <button
                    onClick={() => setSelectedSaleForOS(os)}
                    className="px-3 py-1.5 bg-slate-100 text-slate-600 rounded-lg text-xs font-bold hover:bg-slate-200 transition-colors flex items-center gap-1 dark:bg-slate-800 dark:text-slate-400"
                  >
                    <Printer size={14} /> Imprimir A4
                  </button>
                  <button
                    onClick={() => setSelectedSaleForReceipt(os)}
                    className="px-3 py-1.5 bg-indigo-50 text-indigo-600 rounded-lg text-xs font-bold hover:bg-indigo-100 transition-colors flex items-center gap-1"
                  >
                    <Printer size={14} /> Recibo 80mm
                  </button>
                  <button
                    onClick={() => handleSendSaleWhatsApp(os)}
                    className="px-3 py-1.5 bg-emerald-50 text-emerald-600 rounded-lg text-xs font-bold hover:bg-emerald-100 transition-colors flex items-center gap-1"
                  >
                    <MessageCircle size={14} /> Enviar WhatsApp
                  </button>
                  {handleDeleteSale && (
                    <button
                      onClick={() => handleDeleteSale(os.id)}
                      title="Excluir O.S."
                      className="px-3 py-1.5 bg-rose-50 text-rose-600 rounded-lg text-xs font-bold hover:bg-rose-100 transition-colors flex items-center gap-1 border border-rose-200 dark:bg-rose-950/30 dark:text-rose-400 dark:border-rose-900"
                    >
                      <Trash2 size={14} /> Excluir
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="mt-6 pt-6 border-t border-slate-400 grid grid-cols-2 md:grid-cols-6 gap-4 dark:border-slate-700">
              {(() => {
                const allItems = os.items || os.sale_items || [];
                const toC = (v: number) => Math.round((Number(v) || 0) * 100);
                const internalServices = allItems.filter(i => i.type === 'Adicional Interno');
                const totalAdicionaisCents = internalServices.reduce((acc, i) => acc + toC(i.price * i.quantity), 0);
                const cardFeeItems = allItems.filter(i => i.type === 'Taxa Cartão');
                const cardFeeCents = cardFeeItems.reduce((acc, i) => acc + toC(i.price * i.quantity), 0);
                const laborItems = allItems.filter(i => i.type === 'Serviço' || i.type === 'Serviço Principal' || i.description === 'MÃO DE OBRA / SERVIÇOS AVULSOS');
                const laborCents = laborItems.reduce((acc, i) => acc + toC(i.price * i.quantity), 0) || toC(os.labor_value || 0);

                const partsItems = allItems.filter(i =>
                  (i.product_id || i.type === 'Peça' || (!i.type && i.product_id)) &&
                  i.type !== 'Serviço' && i.type !== 'Serviço Principal' && i.type !== 'Adicional Interno' && i.type !== 'Taxa Cartão'
                );

                const osTotalCents = toC(os.total || 0);
                const partsItemsSumCents = partsItems.reduce((acc, i) => acc + toC(i.price * i.quantity), 0);
                const partsTotalCents = partsItemsSumCents > 0
                  ? partsItemsSumCents
                  : Math.max(0, osTotalCents - laborCents - cardFeeCents);

                const partsCostCents = partsItems.reduce((acc, item) => {
                  const product = products.find(p => p.id === item.product_id);
                  const variant = item.variant_id && Array.isArray(product?.variants)
                    ? product.variants.find((v: any) => String(v.id) === String(item.variant_id))
                    : null;
                  const purchasePrice = Number(variant?.purchase_price) || Number(product?.purchase_price) || 0;
                  return acc + toC(purchasePrice * (Number(item.quantity) || 0));
                }, 0);

                const partsProfitCents = partsTotalCents - partsCostCents;
                const commissionCents = toC(os.commission || 0);
                const totalMecanicoCents = commissionCents + totalAdicionaisCents;
                const expectedNetCents = Math.max(0, osTotalCents - cardFeeCents);
                const lucroLojaCents = expectedNetCents - partsCostCents - totalMecanicoCents;

                const partsTotal = partsTotalCents / 100;
                const partsCost = partsCostCents / 100;
                const partsProfit = partsProfitCents / 100;
                const laborTotal = laborCents / 100;
                const cardFeeTotal = cardFeeCents / 100;
                const expectedNet = expectedNetCents / 100;
                const lucroLoja = lucroLojaCents / 100;
                return (
                  <>
                    <div className="bg-slate-50 p-3 rounded-xl dark:bg-slate-900">
                      <p className="text-[9px] font-bold text-slate-400 uppercase">Peças</p>
                      <p className="font-bold text-slate-700 dark:text-slate-100">{formatBRL(partsTotal)}</p>
                    </div>
                    <div className="bg-slate-50 p-3 rounded-xl dark:bg-slate-900">
                      <p className="text-[9px] font-bold text-slate-400 uppercase">Custo Peças</p>
                      <p className="font-bold text-slate-700 dark:text-slate-100">{formatBRL(partsCost)}</p>
                    </div>
                    <div className="bg-emerald-50 p-3 rounded-xl dark:bg-emerald-950/20">
                      <p className="text-[9px] font-bold text-emerald-500 uppercase">Lucro Peças</p>
                      <p className="font-bold text-emerald-700 dark:text-emerald-400">{formatBRL(partsProfit)}</p>
                    </div>
                    <div className="bg-slate-50 p-3 rounded-xl dark:bg-slate-900">
                      <p className="text-[9px] font-bold text-slate-400 uppercase">Mão de Obra</p>
                      <p className="font-bold text-slate-700 dark:text-slate-100">{formatBRL(laborTotal)}</p>
                    </div>
                    <div className="bg-amber-50 p-3 rounded-xl">
                      <p className="text-[9px] font-bold text-amber-500 uppercase">Comissão</p>
                      <p className="font-bold text-amber-700">{formatBRL(os.commission)}</p>
                    </div>
                    <div className="bg-rose-50 p-3 rounded-xl">
                      <p className="text-[9px] font-bold text-rose-500 uppercase">Lucro Loja</p>
                      <p className="font-bold text-rose-700">{formatBRL(lucroLoja)}</p>
                    </div>
                    {cardFeeTotal > 0 && (
                      <>
                        <div className="bg-sky-50 p-3 rounded-xl dark:bg-sky-950/30 col-span-1 md:col-span-3">
                          <p className="text-[9px] font-bold text-sky-600 dark:text-sky-400 uppercase">Taxa Repassada (Cartão)</p>
                          <p className="font-bold text-sky-700 dark:text-sky-300">{formatBRL(cardFeeTotal)}</p>
                        </div>
                        <div className="bg-emerald-50 p-3 rounded-xl dark:bg-emerald-950/30 col-span-1 md:col-span-3">
                          <p className="text-[9px] font-bold text-emerald-600 dark:text-emerald-400 uppercase">Líquido Previsto da Loja</p>
                          <p className="font-bold text-emerald-700 dark:text-emerald-300">{formatBRL(expectedNet)}</p>
                        </div>
                      </>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        ))}
        {osSales.length === 0 && (
          <div className="bg-white p-12 rounded-2xl border border-dashed border-slate-400 text-center dark:bg-slate-800 dark:border-slate-700">
            <Bike size={48} className="mx-auto text-slate-200 mb-4" />
            <h3 className="text-lg font-bold text-slate-400">Nenhuma Ordem de Serviço encontrada</h3>
            <p className="text-sm text-slate-400 mt-1">Clique em "Nova O.S." para começar um atendimento na oficina.</p>
          </div>
        )}
      </div>
    </div>
  );
};

export default React.memo(OSTab);
